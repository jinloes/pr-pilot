package com.jinloes.prpilot.review;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.review.CopilotSdkRuntime.RuntimeClient;
import com.jinloes.prpilot.review.CopilotSdkRuntime.RuntimeSession;
import com.jinloes.prpilot.review.CopilotSdkRuntime.SessionRequest;
import java.io.File;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ContractTrialTest {
    private static final String DIFF =
            """
            diff --git a/sample.py b/sample.py
            --- a/sample.py
            +++ b/sample.py
            @@ -1 +1 @@
            -value = 1
            +value = 2
            """;

    private static ContractTrial.Input input(String family, List<String> rules) {
        return new ContractTrial.Input(
                "blind-id", family, DIFF, "Which value?", null, null, true, false, rules);
    }

    @Test
    void chatIncludesTheBoundedScanAndCurrentQuestionAfterHistory() throws Exception {
        String prompt = ContractTrial.assemble(input("chat", List.of()), List.of());
        assertThat(prompt)
                .contains("Diff scan incomplete: at least 2", "sample.py", "value = 2")
                .containsSubsequence(
                        "Return only JSON.",
                        "<turn role=\"assistant\">",
                        "<user_message>",
                        "Which value?")
                .doesNotContain("blind-id");
    }

    @Test
    void onlyVerificationSuppressesTheActiveReviewForDraftActions() throws Exception {
        var draft = new LineComment();
        draft.setFile("sample.py");
        draft.setLine(1);
        draft.setBody("Check the value");
        for (String family : List.of("verify", "fix")) {
            var action =
                    new ContractTrial.Input(
                            "blind-id",
                            family,
                            DIFF,
                            "Question",
                            "Excerpt",
                            draft,
                            false,
                            false,
                            List.of());
            String prompt = ContractTrial.assemble(action, List.of());
            assertThat(prompt)
                    .containsSubsequence(
                            "<attachment>",
                            "Location: sample.py:1",
                            "Excerpt",
                            "<user_message>",
                            "Question");
            if (family.equals("verify")) {
                assertThat(prompt)
                        .doesNotContain("Generated review", "\n<review_comments>\n", "<turn role=");
            } else {
                assertThat(prompt)
                        .contains(
                                "Generated review verdict: REQUEST_CHANGES",
                                "\n<review_comments>\n",
                                "Check the value");
            }
        }
    }

    @Nested
    class ChatTransport {
        @Test
        void copilotMatchesProductionSessionExceptForModelPin(@TempDir Path dir) {
            var seen = new ArrayList<SessionRequest>();
            RuntimeClient client =
                    new RuntimeClient() {
                        public void start() {}

                        public void close() {}

                        public void forceStop() {}

                        public RuntimeSession createSession(SessionRequest request)
                                throws IOException {
                            seen.add(request);
                            throw new IOException("offline stop before send");
                        }
                    };
            var service = new CopilotService(dir.toString(), ignored -> client);
            var config =
                    new ContractTrial.Config(
                            true, ReviewProvider.COPILOT, "model-1", "medium", "", List.of());
            assertThatThrownBy(() -> service.chatWithPrompt("question", "medium", ignored -> {}))
                    .isInstanceOf(IOException.class);
            assertThatThrownBy(() -> ContractTrial.copilotChat(service, config, "question"))
                    .isInstanceOf(IOException.class);
            assertThat(seen).hasSize(2);
            assertThat(seen.getLast().model()).isEqualTo("model-1");
            assertThat(seen.getLast().allowReadTools()).isTrue();
            assertThat(seen.getLast().allowsMcp()).isFalse();
            assertThat(seen.getLast())
                    .usingRecursiveComparison()
                    .ignoringFields("model")
                    .isEqualTo(seen.getFirst());
        }

        @Test
        void claudeUsesChatTurnLimitAndExplicitModel(@TempDir Path dir) {
            var service =
                    new ContractTrial.PinnedClaudeChat(dir.toString(), "model-1") {
                        @Override
                        Process buildProcess(File stdoutFile, int maxTurns, String... extraArgs)
                                throws IOException {
                            assertThat(stdoutFile).isNull();
                            assertThat(maxTurns).isEqualTo(ClaudeService.DEFAULT_MAX_TURNS);
                            assertThat(extraArgs).containsExactly("--model", "model-1");
                            throw new IOException("offline stop before launch");
                        }
                    };
            assertThatThrownBy(() -> service.chatWithPrompt("question", ignored -> {}))
                    .isInstanceOf(IOException.class)
                    .hasMessage("offline stop before launch");
        }

        @Test
        void reviewStageTimeoutsDoNotApplyToChat() {
            assertThat(ContractTrial.reviewTimeout("selection"))
                    .isLessThan(ContractTrial.reviewTimeout("rule"));
            assertThat(ContractTrial.reviewTimeout("follow-up"))
                    .isLessThan(ContractTrial.reviewTimeout("critique"));
            assertThatThrownBy(() -> ContractTrial.reviewTimeout("chat"))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void followUpUsesTheSelectedGapAndOnlyRecallAddsCandidateInstructions() throws Exception {
        assertThat(ContractTrial.assemble(input("follow-up", List.of()), List.of()))
                .contains("<follow_up_directives>", "G007", "sample.py", "1| +value = 2");
        assertThat(ContractTrial.assemble(input("primary", List.of()), List.of()))
                .doesNotContain("<recall_mode>");
        assertThat(ContractTrial.assemble(input("recall", List.of()), List.of()))
                .contains("<recall_mode>", "Verify:");
    }

    @Test
    void missingRulesAndUnknownFamiliesCannotFallBackToPrimary() {
        assertThatThrownBy(
                        () -> ContractTrial.assemble(input("rule", List.of("absent")), List.of()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Missing rule: [absent]");
        assertThatThrownBy(() -> ContractTrial.assemble(input("unknown", List.of()), List.of()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Unknown prompt family unknown");
    }

    @Test
    void directWorkerRejectsUnpinnedModels() {
        assertThat(ContractTrial.pinned(null)).isFalse();
        for (String alias : List.of("", " ", "auto", "DEFAULT", "vendor/model-latest")) {
            assertThat(ContractTrial.pinned(alias)).as(alias).isFalse();
        }
        assertThat(ContractTrial.pinned("vendor/model-20250101")).isTrue();
    }
}
