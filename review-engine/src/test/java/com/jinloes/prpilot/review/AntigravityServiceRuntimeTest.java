package com.jinloes.prpilot.review;

import static com.jinloes.prpilot.review.AntigravityServiceTestSupport.agentDeltaFrame;
import static com.jinloes.prpilot.review.AntigravityServiceTestSupport.resultFrame;
import static com.jinloes.prpilot.review.AntigravityServiceTestSupport.reviewJson;
import static com.jinloes.prpilot.review.AntigravityServiceTestSupport.sampleReviewRequest;
import static com.jinloes.prpilot.review.AntigravityServiceTestSupport.toolFrame;
import static org.assertj.core.api.Assertions.assertThat;

import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.review.AntigravityServiceTestSupport.StubProcess;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class AntigravityServiceRuntimeTest {

    @Nested
    class OpenWorkspaceScope {

        @TempDir Path tempDir;

        @Test
        void reusesReadAndToolFreeWorkspacesAcrossOpenWorkspaceScopeAndCleansUpOnClose()
                throws Exception {
            Files.writeString(tempDir.resolve("Widget.java"), "class Widget {}\n");
            List<Path> createdReadDirs = new ArrayList<>();
            List<Path> createdToolFreeDirs = new ArrayList<>();
            List<Path> seenProcessDirs = new ArrayList<>();
            String ndjsonLine = resultFrame("SUCCESS", reviewJson("Scoped.", "APPROVE"));

            AntigravityService service =
                    new AntigravityService(tempDir.toString()) {
                        @Override
                        AntigravityIsolatedWorkspace createIsolatedWorkspace(
                                File projectRoot, boolean allowReadTools) throws IOException {
                            AntigravityIsolatedWorkspace ws =
                                    super.createIsolatedWorkspace(projectRoot, allowReadTools);
                            if (allowReadTools) {
                                createdReadDirs.add(ws.isolatedDir());
                            } else {
                                createdToolFreeDirs.add(ws.isolatedDir());
                            }
                            return ws;
                        }

                        @Override
                        Process buildProcess(AntigravityIsolatedWorkspace workspace, String model) {
                            seenProcessDirs.add(workspace.isolatedDir());
                            return new StubProcess(0, ndjsonLine, "", new ByteArrayOutputStream());
                        }
                    };

            ReviewProviderExecutor executor =
                    new ReviewProviderExecutor.AntigravityExecutor(
                            service, "gemini-3.8-flash-high");
            try (Closeable outer = executor.openSessionScope();
                    Closeable nested = executor.openSessionScope()) {
                executor.complete("Read pass 1", 5_000, true, false, ignored -> {});
                executor.complete("Read pass 2", 5_000, true, false, ignored -> {});
                executor.complete("Rule selection 1", 5_000, false, false, ignored -> {});
                executor.complete("Rule selection 2", 5_000, false, false, ignored -> {});
                assertThat(createdReadDirs).hasSize(1);
                assertThat(createdToolFreeDirs).hasSize(1);
                assertThat(createdReadDirs.get(0)).exists();
                assertThat(createdToolFreeDirs.get(0)).exists();
            }

            assertThat(seenProcessDirs)
                    .containsExactly(
                            createdReadDirs.get(0),
                            createdReadDirs.get(0),
                            createdToolFreeDirs.get(0),
                            createdToolFreeDirs.get(0));
            assertThat(createdReadDirs.get(0)).doesNotExist();
            assertThat(createdToolFreeDirs.get(0)).doesNotExist();
        }
    }

    @Nested
    class LiveStreaming {

        @TempDir Path tempDir;

        @Test
        void streamsStatusesAndChunksLiveBeforeProcessExits() throws Exception {
            BlockingQueue<byte[]> stdoutFrames = new LinkedBlockingQueue<>();
            InputStream stdoutReader = new QueueInputStream(stdoutFrames);
            CountDownLatch allowExit = new CountDownLatch(1);
            CountDownLatch sawLiveChunk = new CountDownLatch(1);
            List<String> statuses = new CopyOnWriteArrayList<>();
            List<String> chunks = new CopyOnWriteArrayList<>();
            String reviewJson = reviewJson("Live streamed.", "APPROVE");

            AntigravityService service =
                    new AntigravityService(tempDir.toString()) {
                        @Override
                        Process buildProcess(AntigravityIsolatedWorkspace workspace, String model) {
                            Path inspected = workspace.isolatedDir().resolve("Widget.java");
                            try {
                                stdoutFrames.put(
                                        (toolFrame(inspected.toString())
                                                        + "\n"
                                                        + agentDeltaFrame("{\"summary\":")
                                                        + "\n")
                                                .getBytes(StandardCharsets.UTF_8));
                            } catch (IOException | InterruptedException e) {
                                throw new RuntimeException(e);
                            }
                            return new BlockingExitProcess(stdoutReader, allowExit);
                        }
                    };

            PRReviewRequest req = sampleReviewRequest(2, "Stream");
            ExecutorService caller = Executors.newSingleThreadExecutor();
            try {
                Future<ReviewResult> future =
                        caller.submit(
                                () ->
                                        service.reviewPR(
                                                req,
                                                "gemini-3.8-flash-high",
                                                statuses::add,
                                                (kind, text) -> {
                                                    chunks.add(kind + ":" + text);
                                                    sawLiveChunk.countDown();
                                                },
                                                false));

                assertThat(sawLiveChunk.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(future.isDone()).isFalse();
                assertThat(statuses).contains("read_file(Path=Widget.java)");
                assertThat(chunks).containsExactly("text:{\"summary\":");

                stdoutFrames.put(
                        (resultFrame("SUCCESS", reviewJson) + "\n")
                                .getBytes(StandardCharsets.UTF_8));
                stdoutFrames.put(new byte[0]);
                allowExit.countDown();

                ReviewResult result = future.get(5, TimeUnit.SECONDS);
                assertThat(result.getSummary()).isEqualTo("Live streamed.");
            } finally {
                stdoutFrames.offer(new byte[0]);
                allowExit.countDown();
                caller.shutdownNow();
            }
        }
    }

    @Nested
    class ConcurrencyBounds {

        @TempDir Path tempDir;

        @Test
        void boundsConcurrentProcessesToConfiguredLimit() throws Exception {
            AtomicInteger active = new AtomicInteger();
            AtomicInteger maxObserved = new AtomicInteger();
            CountDownLatch twoRunning = new CountDownLatch(2);
            CountDownLatch releaseFirstWave = new CountDownLatch(1);
            String ndjsonLine = resultFrame("SUCCESS", reviewJson("Bounded.", "APPROVE"));

            AntigravityService service =
                    new AntigravityService(tempDir.toString(), new CancellationToken(), 2) {
                        @Override
                        Process buildProcess(AntigravityIsolatedWorkspace workspace, String model) {
                            int now = active.incrementAndGet();
                            maxObserved.accumulateAndGet(now, Math::max);
                            twoRunning.countDown();
                            return new StubProcess(0, ndjsonLine, "", new ByteArrayOutputStream()) {
                                @Override
                                public boolean waitFor(long timeout, TimeUnit unit)
                                        throws InterruptedException {
                                    try {
                                        return releaseFirstWave.await(timeout, unit);
                                    } finally {
                                        active.decrementAndGet();
                                    }
                                }
                            };
                        }
                    };

            ExecutorService pool = Executors.newFixedThreadPool(4);
            try (Closeable ignored = service.openWorkspaceScope()) {
                List<Future<String>> futures = new ArrayList<>();
                for (int i = 0; i < 4; i++) {
                    futures.add(
                            pool.submit(
                                    () ->
                                            service.completeReviewPrompt(
                                                    "Pass", null, false, 5_000, s -> {})));
                }
                assertThat(twoRunning.await(5, TimeUnit.SECONDS)).isTrue();
                Thread.sleep(100);
                assertThat(maxObserved.get()).isEqualTo(2);
                releaseFirstWave.countDown();
                for (Future<String> future : futures) {
                    assertThat(future.get(5, TimeUnit.SECONDS)).contains("Bounded.");
                }
                assertThat(maxObserved.get()).isLessThanOrEqualTo(2);
            } finally {
                releaseFirstWave.countDown();
                pool.shutdownNow();
            }
        }
    }

    private static final class QueueInputStream extends InputStream {
        private final BlockingQueue<byte[]> frames;
        private byte[] current = new byte[0];
        private int pos = 0;
        private boolean eof = false;

        QueueInputStream(BlockingQueue<byte[]> frames) {
            this.frames = frames;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n == -1 ? -1 : (one[0] & 0xFF);
        }

        @Override
        public int read(byte[] buf, int off, int len) throws IOException {
            if (eof || len == 0) {
                return eof ? -1 : 0;
            }
            while (pos >= current.length) {
                try {
                    byte[] next = frames.take();
                    if (next.length == 0) {
                        eof = true;
                        return -1;
                    }
                    current = next;
                    pos = 0;
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException(e);
                }
            }
            int count = Math.min(len, current.length - pos);
            System.arraycopy(current, pos, buf, off, count);
            pos += count;
            return count;
        }
    }

    private static final class BlockingExitProcess extends Process {
        private final InputStream stdout;
        private final CountDownLatch allowExit;

        BlockingExitProcess(InputStream stdout, CountDownLatch allowExit) {
            this.stdout = stdout;
            this.allowExit = allowExit;
        }

        @Override
        public OutputStream getOutputStream() {
            return new ByteArrayOutputStream();
        }

        @Override
        public InputStream getInputStream() {
            return stdout;
        }

        @Override
        public InputStream getErrorStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public int waitFor() throws InterruptedException {
            allowExit.await();
            return 0;
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            return allowExit.await(timeout, unit);
        }

        @Override
        public int exitValue() {
            return 0;
        }

        @Override
        public void destroy() {}

        @Override
        public Process destroyForcibly() {
            return this;
        }

        @Override
        public boolean isAlive() {
            return allowExit.getCount() > 0;
        }
    }
}
