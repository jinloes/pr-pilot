package com.jinloes.prpilot.review;

import com.jinloes.prpilot.model.ChatContext;
import com.jinloes.prpilot.model.ChatMessage;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.ReviewResult;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import org.apache.commons.io.IOUtils;
import org.apache.commons.lang3.StringUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Drives Google Antigravity CLI ({@code agy}) in headless {@code stream-json} mode inside an {@link
 * AntigravityIsolatedWorkspace}.
 *
 * <p>Model slugs in Antigravity encode their own thinking tier (for example {@code
 * gemini-3.8-flash-high} or {@code claude-opus-4-6-thinking}) and {@code agy} exits non-zero when
 * {@code --effort} is combined with tier-encoded or non-effort models, so {@code --effort} is
 * deliberately never passed.
 */
public class AntigravityService {

    private static final Logger log = LoggerFactory.getLogger(AntigravityService.class);

    private static final String STATUS_GENERATING = "Generating review…";

    /**
     * Caps simultaneous {@code agy} child processes per service so parallel pipeline stages
     * (primary, hygiene, and up to {@code RULE_CONCURRENCY} rules) do not launch 5+ concurrent Go +
     * Cortex runtimes and contend on local CPU/disk or upstream Cloud Code rate limits.
     */
    static final int MAX_CONCURRENT_PROCESSES = 3;

    private static final ExecutorService ioExecutor =
            Executors.newCachedThreadPool(
                    runnable -> {
                        Thread thread = new Thread(runnable, "pr-pilot-agy-io");
                        thread.setDaemon(true);
                        return thread;
                    });

    private final File workingDir;
    private final File projectDir;
    private final CancellationToken cancellationToken;
    private final Semaphore processPermits;
    private final Set<Process> activeProcesses = ConcurrentHashMap.newKeySet();

    private final Object workspaceScopeLock = new Object();
    private int workspaceScopeDepth = 0;
    private SharedWorkspace sharedReadWorkspace;
    private SharedWorkspace sharedToolFreeWorkspace;

    public AntigravityService() {
        this(null, new CancellationToken());
    }

    public AntigravityService(String projectDir) {
        this(projectDir, new CancellationToken());
    }

    public AntigravityService(String projectDir, CancellationToken cancellationToken) {
        this(projectDir, cancellationToken, MAX_CONCURRENT_PROCESSES);
    }

    AntigravityService(
            String projectDir, CancellationToken cancellationToken, int maxConcurrentProcesses) {
        if (maxConcurrentProcesses < 1) {
            throw new IllegalArgumentException("maxConcurrentProcesses must be >= 1");
        }
        this.projectDir = StringUtils.isNotBlank(projectDir) ? new File(projectDir) : null;
        this.workingDir =
                this.projectDir != null
                        ? this.projectDir
                        : new File(System.getProperty("user.home", "/"));
        this.cancellationToken = Objects.requireNonNull(cancellationToken);
        this.processPermits = new Semaphore(maxConcurrentProcesses, true);
    }

    public ReviewResult reviewPR(
            PRReviewRequest request,
            String model,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk,
            boolean selfCritique)
            throws IOException, InterruptedException {
        try (Closeable ignored = selfCritique ? openWorkspaceScope() : () -> {}) {
            ReviewPassResult pass = reviewPass(request, model, onStatus, onChunk);
            ReviewResult draft = pass.review();
            if (!selfCritique) {
                return CiFindingSuppressor.suppress(draft, request.getCiAnnotations());
            }
            onStatus.accept(ClaudeService.STATUS_REFINING);
            try {
                return CiFindingSuppressor.suppress(
                        runReview(
                                ReviewCritiquePrompts.buildCritiquePrompt(request, draft),
                                model,
                                onStatus,
                                onChunk),
                        request.getCiAnnotations());
            } catch (InterruptedException interrupted) {
                throw interrupted;
            } catch (Exception e) {
                log.warn("Antigravity self-critique pass failed; keeping first-pass review", e);
                return CiFindingSuppressor.suppress(draft, request.getCiAnnotations());
            }
        }
    }

    public ReviewResult reviewPR(
            PRReviewRequest request,
            String model,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk)
            throws IOException, InterruptedException {
        return reviewPR(request, model, onStatus, onChunk, false);
    }

    public ReviewResult reviewPR(PRReviewRequest request, String model, Consumer<String> onStatus)
            throws IOException, InterruptedException {
        return reviewPR(request, model, onStatus, null, false);
    }

    ReviewPassResult reviewPass(
            PRReviewRequest request,
            String model,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk)
            throws IOException, InterruptedException {
        InspectionManifest manifest = InspectionManifest.fromDiff(request.getDiff());
        String prompt = ReviewPrompts.buildPrompt(request, manifest);
        log.info(
                "Antigravity review prompt: {} chars — diff {} chars, CI {} chars, commits {} chars",
                prompt.length(),
                StringUtils.length(request.getDiff()),
                StringUtils.length(request.getCiStatus()),
                StringUtils.length(request.getCommits()));
        onStatus.accept(STATUS_GENERATING);
        String raw = runRawReview(prompt, model, onStatus, onChunk, reviewTimeoutMillis(), true);
        try {
            return ReviewPassParser.parse(
                    raw, manifest, workingDir, ReviewResultParser.maxComments(request));
        } catch (Exception parseEx) {
            log.warn("Failed to parse Antigravity review JSON (output chars: {})", raw.length());
            throw new IOException("Failed to parse review JSON from Antigravity output.", parseEx);
        }
    }

    String completeReviewPrompt(
            String prompt,
            String model,
            boolean allowReadTools,
            long timeoutMillis,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        return runRawReview(prompt, model, onStatus, null, timeoutMillis, allowReadTools);
    }

    File projectDir() {
        return projectDir;
    }

    void throwIfCancelled() throws InterruptedException {
        cancellationToken.throwIfCancelled();
    }

    /**
     * Reuses at most one read-enabled and one tool-free {@link AntigravityIsolatedWorkspace} across
     * every review pass inside the returned scope, avoiding repeated directory/junction setup on
     * Windows and keeping the workspace path stable for upstream prompt-prefix caching. Calls
     * outside a scope create and close an isolated workspace per invocation.
     */
    Closeable openWorkspaceScope() {
        synchronized (workspaceScopeLock) {
            workspaceScopeDepth++;
        }
        AtomicBoolean closed = new AtomicBoolean();
        return () -> {
            if (!closed.compareAndSet(false, true)) return;
            SharedWorkspace readToRelease = null;
            SharedWorkspace toolFreeToRelease = null;
            synchronized (workspaceScopeLock) {
                if (--workspaceScopeDepth <= 0) {
                    workspaceScopeDepth = 0;
                    readToRelease = sharedReadWorkspace;
                    sharedReadWorkspace = null;
                    toolFreeToRelease = sharedToolFreeWorkspace;
                    sharedToolFreeWorkspace = null;
                }
            }
            if (readToRelease != null) readToRelease.release();
            if (toolFreeToRelease != null) toolFreeToRelease.release();
        };
    }

    private WorkspaceLease acquireWorkspace(boolean allowReadTools)
            throws IOException, InterruptedException {
        cancellationToken.throwIfCancelled();
        synchronized (workspaceScopeLock) {
            if (workspaceScopeDepth > 0) {
                SharedWorkspace existing =
                        allowReadTools ? sharedReadWorkspace : sharedToolFreeWorkspace;
                if (existing != null && existing.tryRetain()) {
                    return new WorkspaceLease(existing.workspace, existing::release);
                }
                AntigravityIsolatedWorkspace created =
                        createIsolatedWorkspace(projectDir, allowReadTools);
                SharedWorkspace shared = new SharedWorkspace(created);
                shared.tryRetain();
                if (allowReadTools) {
                    sharedReadWorkspace = shared;
                } else {
                    sharedToolFreeWorkspace = shared;
                }
                return new WorkspaceLease(created, shared::release);
            }
        }
        AntigravityIsolatedWorkspace standalone =
                createIsolatedWorkspace(projectDir, allowReadTools);
        return new WorkspaceLease(standalone, standalone::close);
    }

    AntigravityIsolatedWorkspace createIsolatedWorkspace(File projectRoot, boolean allowReadTools)
            throws IOException {
        return AntigravityIsolatedWorkspace.create(projectRoot, allowReadTools);
    }

    private ReviewResult runReview(
            String prompt,
            String model,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk)
            throws IOException, InterruptedException {
        String raw = runRawReview(prompt, model, onStatus, onChunk, reviewTimeoutMillis(), true);
        try {
            return ReviewResultParser.parseReview(raw);
        } catch (Exception parseEx) {
            log.warn("Failed to parse Antigravity review JSON (output chars: {})", raw.length());
            throw new IOException("Failed to parse review JSON from Antigravity output.", parseEx);
        }
    }

    private String runRawReview(
            String prompt,
            String model,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk,
            long timeoutMillis,
            boolean allowReadTools)
            throws IOException, InterruptedException {
        cancellationToken.throwIfCancelled();
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
        if (!processPermits.tryAcquire(timeoutMillis, TimeUnit.MILLISECONDS)) {
            throw new IOException("Review timed out — provider pass exceeded its time limit.");
        }
        Process process = null;
        try (WorkspaceLease workspaceLease = acquireWorkspace(allowReadTools)) {
            cancellationToken.throwIfCancelled();
            AntigravityIsolatedWorkspace workspace = workspaceLease.workspace();
            process = buildProcess(workspace, model);
            activeProcesses.add(process);
            if (cancellationToken.isCancelled()) {
                cancelCurrentRequest();
                cancellationToken.throwIfCancelled();
            }

            String stdinPayload = AntigravityStreamParser.encodeUserPromptLine(prompt);
            Process finalProcess = process;
            Path isolatedRoot = workspace.isolatedDir();
            CompletableFuture<String> stderrFuture = drainStderr(process);
            CompletableFuture<Void> stdinFuture =
                    CompletableFuture.runAsync(
                            () -> writeStdin(finalProcess, stdinPayload), ioExecutor);
            CompletableFuture<AntigravityStreamParser.ParsedStream> stdoutFuture =
                    CompletableFuture.supplyAsync(
                            () -> readReviewStream(finalProcess, isolatedRoot, onStatus, onChunk),
                            ioExecutor);

            long remainingMillis =
                    Math.max(1L, TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime()));
            boolean finished = process.waitFor(remainingMillis, TimeUnit.MILLISECONDS);
            if (!finished) {
                terminateProcess(process, stdinFuture, stdoutFuture, stderrFuture);
                throw new IOException("Review timed out — provider pass exceeded its time limit.");
            }
            cancellationToken.throwIfCancelled();
            int exitCode = process.exitValue();
            String stderr = awaitIo(stderrFuture, "read review stderr");
            if (exitCode != 0) {
                stdinFuture.cancel(true);
                AntigravityStreamParser.ErrorInfo errorInfo = null;
                try {
                    errorInfo = awaitIo(stdoutFuture, "read review stdout").error();
                } catch (IOException ignored) {
                    // Fall back to exit code and stderr when stdout could not be read.
                }
                throw new IOException(formatExitFailure(exitCode, stderr, errorInfo));
            }
            AntigravityStreamParser.ParsedStream parsed =
                    awaitIo(stdoutFuture, "read review stdout");
            awaitIo(stdinFuture, "write the review prompt");

            AntigravityStreamParser.Usage usage = parsed.usage();
            if (usage != null) {
                log.info(
                        "agy review stream completed ({} chars, turns={}, inputTokens={}, cacheReadTokens={}, outputTokens={}, thinkingTokens={}, totalTokens={})",
                        parsed.charsRead(),
                        usage.numTurns(),
                        usage.inputTokens(),
                        usage.cacheReadTokens(),
                        usage.outputTokens(),
                        usage.thinkingTokens(),
                        usage.totalTokens());
            } else {
                log.info("agy review stream completed ({} chars)", parsed.charsRead());
            }
            return AntigravityStreamParser.requireRawOutput(parsed, parsed.charsRead(), stderr);
        } finally {
            try {
                cleanupProcess(process);
            } finally {
                processPermits.release();
            }
        }
    }

    public String chat(
            ChatContext context,
            List<ChatMessage> history,
            String userMessage,
            String model,
            Consumer<String> onChunk)
            throws IOException, InterruptedException {
        String prompt = ReviewChatPrompts.buildChatPrompt(context, history, userMessage);
        return runChat(prompt, model, onChunk);
    }

    public String chat(
            ChatContext context,
            List<ChatMessage> history,
            String userMessage,
            Consumer<String> onChunk)
            throws IOException, InterruptedException {
        return chat(context, history, userMessage, "", onChunk);
    }

    public String chatWithPrompt(String rawPrompt, String model, Consumer<String> onChunk)
            throws IOException, InterruptedException {
        return runChat(rawPrompt, model, onChunk);
    }

    public String chatWithPrompt(String rawPrompt, Consumer<String> onChunk)
            throws IOException, InterruptedException {
        return chatWithPrompt(rawPrompt, "", onChunk);
    }

    private String runChat(String prompt, String model, Consumer<String> onChunk)
            throws IOException, InterruptedException {
        cancellationToken.throwIfCancelled();
        long timeoutMillis = chatTimeoutMillis();
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
        if (!processPermits.tryAcquire(timeoutMillis, TimeUnit.MILLISECONDS)) {
            throw new IOException("Chat timed out — agy did not finish within 10 minutes.");
        }
        Process process = null;
        try (WorkspaceLease workspaceLease = acquireWorkspace(true)) {
            cancellationToken.throwIfCancelled();
            AntigravityIsolatedWorkspace workspace = workspaceLease.workspace();
            process = buildProcess(workspace, model);
            activeProcesses.add(process);
            if (cancellationToken.isCancelled()) {
                cancelCurrentRequest();
                cancellationToken.throwIfCancelled();
            }

            String stdinPayload = AntigravityStreamParser.encodeUserPromptLine(prompt);
            Process finalProcess = process;
            Path isolatedRoot = workspace.isolatedDir();
            CompletableFuture<Void> stdinFuture =
                    CompletableFuture.runAsync(
                            () -> writeStdin(finalProcess, stdinPayload), ioExecutor);
            CompletableFuture<String> stderrFuture = drainStderr(process);
            CompletableFuture<String> stdoutFuture =
                    CompletableFuture.supplyAsync(
                            () -> readChatStream(finalProcess, isolatedRoot, onChunk), ioExecutor);

            long remainingMillis =
                    Math.max(1L, TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime()));
            boolean finished = process.waitFor(remainingMillis, TimeUnit.MILLISECONDS);
            if (!finished) {
                terminateProcess(process, stdinFuture, stdoutFuture, stderrFuture);
                throw new IOException("Chat timed out — agy did not finish within 10 minutes.");
            }
            cancellationToken.throwIfCancelled();
            int exitCode = process.exitValue();
            String stderr = awaitIo(stderrFuture, "read chat stderr");
            String response;
            try {
                response = awaitIo(stdoutFuture, "read chat stdout");
            } catch (IOException streamFailure) {
                stdinFuture.cancel(true);
                if (exitCode != 0 && StringUtils.isNotBlank(stderr)) {
                    throw new IOException(
                            "agy exited " + exitCode + ": " + stderr.trim(), streamFailure);
                }
                throw streamFailure;
            }
            if (exitCode != 0) {
                stdinFuture.cancel(true);
                throw new IOException(
                        "agy exited "
                                + exitCode
                                + (StringUtils.isBlank(stderr) ? "" : ": " + stderr.trim()));
            }
            awaitIo(stdinFuture, "write the chat prompt");
            return response;
        } finally {
            try {
                cleanupProcess(process);
            } finally {
                processPermits.release();
            }
        }
    }

    public void cancelCurrentRequest() {
        cancellationToken.cancel();
        for (Process process : activeProcesses) {
            if (activeProcesses.remove(process)) {
                ClaudeService.destroyProcessTree(process);
            }
        }
    }

    Process buildProcess(AntigravityIsolatedWorkspace workspace, String model) throws IOException {
        String binary = findAntigravityBinary();
        boolean cmdShim = BinaryLocator.isWindowsBatchShim(binary);
        List<String> cmd =
                prepareCommand(
                        binary,
                        cmdShim,
                        BinaryLocator.resolveComSpec(System.getenv()),
                        workspace.settingsFile(),
                        model);
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(workspace.isolatedDir().toFile());
        String userHome = System.getProperty("user.home", "/");
        pb.environment().put("HOME", userHome);
        BinaryLocator.putPathEnv(pb.environment(), userHome);
        return pb.start();
    }

    static List<String> prepareCommand(
            String binary, boolean cmdShim, String comSpec, Path settingsFile, String model)
            throws IOException {
        List<String> cliArgs = new ArrayList<>();
        // Antigravity's Go flag parser defines --print as a string option; "--print=" enables
        // headless print mode with an empty inline prompt so --input-format stream-json drives
        // the turn from stdin without consuming the next flag as the prompt.
        cliArgs.add("--print=");
        cliArgs.add("--input-format");
        cliArgs.add("stream-json");
        cliArgs.add("--output-format");
        cliArgs.add("stream-json");
        cliArgs.add("--agent");
        cliArgs.add(AntigravityIsolatedWorkspace.REVIEWER_AGENT_NAME);
        cliArgs.add("--settings");
        cliArgs.add(settingsFile.toAbsolutePath().toString());
        cliArgs.add("--disable-slash-commands");
        if (StringUtils.isNotBlank(model)) {
            String trimmedModel = model.trim();
            validateCliOptionValue(trimmedModel, "model");
            cliArgs.add("--model");
            cliArgs.add(trimmedModel);
        }
        if (cmdShim) {
            return BinaryLocator.buildCommand(
                    binary,
                    true,
                    Map.of("ComSpec", StringUtils.defaultIfBlank(comSpec, "cmd.exe")),
                    cliArgs);
        }
        List<String> cmd = new ArrayList<>(cliArgs.size() + 1);
        cmd.add(binary);
        cmd.addAll(cliArgs);
        return cmd;
    }

    static void validateCliOptionValue(String value, String optionName) throws IOException {
        String trimmed = value == null ? "" : value.trim();
        if (trimmed.isEmpty() || trimmed.startsWith("-")) {
            throw new IOException("Invalid Antigravity CLI " + optionName + " value.");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char ch = trimmed.charAt(i);
            if (ch < 0x20 || ch == 0x7F) {
                throw new IOException("Invalid Antigravity CLI " + optionName + " value.");
            }
        }
    }

    static String formatExitFailure(
            int exitCode, String stderr, AntigravityStreamParser.ErrorInfo errorInfo) {
        String trimmedStderr = StringUtils.trimToEmpty(stderr);
        String streamError = errorInfo == null ? "" : StringUtils.trimToEmpty(errorInfo.message());
        String detail;
        if (!streamError.isEmpty() && !trimmedStderr.isEmpty()) {
            detail =
                    trimmedStderr.contains(streamError)
                            ? trimmedStderr
                            : streamError + " (" + trimmedStderr + ")";
        } else {
            detail = !streamError.isEmpty() ? streamError : trimmedStderr;
        }
        return "agy exited " + exitCode + (detail.isEmpty() ? "" : ": " + detail);
    }

    long reviewTimeoutMillis() {
        return TimeUnit.MINUTES.toMillis(30);
    }

    long chatTimeoutMillis() {
        return TimeUnit.MINUTES.toMillis(10);
    }

    private CompletableFuture<String> drainStderr(Process process) {
        return CompletableFuture.supplyAsync(
                () -> {
                    try {
                        return IOUtils.toString(process.getErrorStream(), StandardCharsets.UTF_8);
                    } catch (IOException e) {
                        return "";
                    }
                },
                ioExecutor);
    }

    private static AntigravityStreamParser.ParsedStream readReviewStream(
            Process process,
            Path isolatedRoot,
            Consumer<String> onStatus,
            BiConsumer<String, String> onChunk) {
        try (var reader = new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)) {
            return AntigravityStreamParser.parseReviewStream(
                    reader, isolatedRoot, onStatus, onChunk);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static final class SharedWorkspace {
        private final AntigravityIsolatedWorkspace workspace;
        private int refCount = 1;

        SharedWorkspace(AntigravityIsolatedWorkspace workspace) {
            this.workspace = workspace;
        }

        synchronized boolean tryRetain() {
            if (refCount <= 0) {
                return false;
            }
            refCount++;
            return true;
        }

        void release() {
            boolean shouldClose = false;
            synchronized (this) {
                if (--refCount == 0) {
                    shouldClose = true;
                }
            }
            if (shouldClose) {
                workspace.close();
            }
        }
    }

    private static final class WorkspaceLease implements Closeable {
        private final AntigravityIsolatedWorkspace workspace;
        private final Runnable releaseAction;
        private final AtomicBoolean closed = new AtomicBoolean();

        WorkspaceLease(AntigravityIsolatedWorkspace workspace, Runnable releaseAction) {
            this.workspace = workspace;
            this.releaseAction = releaseAction;
        }

        AntigravityIsolatedWorkspace workspace() {
            return workspace;
        }

        @Override
        public void close() {
            if (closed.compareAndSet(false, true)) {
                releaseAction.run();
            }
        }
    }

    private static String readChatStream(
            Process process, Path isolatedRoot, Consumer<String> onChunk) {
        try (var reader = new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)) {
            return AntigravityStreamParser.parseChatStream(reader, isolatedRoot, onChunk);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static void writeStdin(Process process, String payload) {
        try (var out = process.getOutputStream()) {
            IOUtils.write(payload, out, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static <T> T awaitIo(CompletableFuture<T> future, String operation)
            throws IOException, InterruptedException {
        try {
            return future.get(5, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof UncheckedIOException unchecked) {
                throw unchecked.getCause();
            }
            throw new IOException("Failed to " + operation + ".", cause);
        } catch (TimeoutException e) {
            future.cancel(true);
            throw new IOException("Timed out while waiting to " + operation + ".", e);
        }
    }

    private void cleanupProcess(Process process) {
        if (process == null) {
            return;
        }
        activeProcesses.remove(process);
        if (process.isAlive()) {
            ClaudeService.destroyProcessTree(process);
            try {
                process.waitFor(5, TimeUnit.SECONDS);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        } else {
            ClaudeService.destroyProcessTree(process);
        }
    }

    private static void terminateProcess(Process process, CompletableFuture<?>... ioFutures)
            throws InterruptedException {
        ClaudeService.destroyProcessTree(process);
        process.waitFor(5, TimeUnit.SECONDS);
        for (CompletableFuture<?> future : ioFutures) {
            future.cancel(true);
        }
    }

    public static String findAntigravityBinary() {
        return BinaryLocator.findBinary("agy", antigravityBinaryCandidates());
    }

    /** Proactive preflight: true when the {@code agy} CLI is resolvable without spawning it. */
    public static boolean isBinaryAvailable() {
        return BinaryLocator.isBinaryAvailable("agy", antigravityBinaryCandidates());
    }

    private static List<String> antigravityBinaryCandidates() {
        return BinaryLocator.candidatePaths("agy");
    }
}
