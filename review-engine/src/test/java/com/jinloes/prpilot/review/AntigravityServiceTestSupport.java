package com.jinloes.prpilot.review;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.PullRequest;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

final class AntigravityServiceTestSupport {

    private static final ObjectMapper JSON = new ObjectMapper();

    private AntigravityServiceTestSupport() {}

    static PRReviewRequest sampleReviewRequest(int number, String title) {
        PullRequest pr =
                new PullRequest(
                        title,
                        "https://github.com/acme/widgets/pull/" + number,
                        "acme",
                        "widgets",
                        number,
                        "",
                        "alice",
                        "2026-01-01T00:00:00Z",
                        false);
        return PRReviewRequest.builder(
                        pr,
                        "diff --git a/Widget.java b/Widget.java\n"
                                + "--- a/Widget.java\n"
                                + "+++ b/Widget.java\n"
                                + "@@ -1 +1 @@\n"
                                + "+class Widget {}\n")
                .build();
    }

    static String reviewJson(String summary, String verdict) throws IOException {
        ObjectNode root = JSON.createObjectNode();
        root.put("summary", summary);
        root.put("verdict", verdict);
        root.putArray("lineComments");
        return JSON.writeValueAsString(root);
    }

    static String agentDeltaFrame(String textDelta) throws IOException {
        ObjectNode root = JSON.createObjectNode();
        ObjectNode step = root.put("event", "step_update").putObject("step_update");
        step.put("state", "ACTIVE");
        step.put("step_type", "agent_response");
        step.put("text_delta", textDelta);
        return JSON.writeValueAsString(root);
    }

    static String toolFrame(String path) throws IOException {
        ObjectNode root = JSON.createObjectNode();
        ObjectNode step = root.put("event", "step_update").putObject("step_update");
        step.put("state", "ACTIVE");
        step.put("step_type", "tool");
        step.put("tool_name", "read_file");
        ObjectNode info = step.putObject("tool_info");
        info.put("name", "read_file");
        info.putObject("parameters").put("Path", path);
        return JSON.writeValueAsString(root);
    }

    static String resultFrame(String status, String response) throws IOException {
        ObjectNode root = JSON.createObjectNode();
        root.put("event", "result");
        ObjectNode res = root.putObject("result");
        res.put("status", status);
        res.put("response", response);
        return JSON.writeValueAsString(root);
    }

    static class StubProcess extends Process {
        private final int exitCode;
        private final ByteArrayInputStream stdout;
        private final ByteArrayInputStream stderr;
        private final OutputStream stdin;

        StubProcess(int exitCode, String stdoutText, String stderrText, OutputStream stdin) {
            this.exitCode = exitCode;
            this.stdout = new ByteArrayInputStream(stdoutText.getBytes(StandardCharsets.UTF_8));
            this.stderr = new ByteArrayInputStream(stderrText.getBytes(StandardCharsets.UTF_8));
            this.stdin = stdin;
        }

        @Override
        public OutputStream getOutputStream() {
            return stdin;
        }

        @Override
        public InputStream getInputStream() {
            return stdout;
        }

        @Override
        public InputStream getErrorStream() {
            return stderr;
        }

        @Override
        public int waitFor() {
            return exitCode;
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            return true;
        }

        @Override
        public int exitValue() {
            return exitCode;
        }

        @Override
        public void destroy() {}

        @Override
        public Process destroyForcibly() {
            return this;
        }

        @Override
        public boolean isAlive() {
            return false;
        }
    }
}
