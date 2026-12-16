package com.jinloes.prpilot.review;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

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
                .containsSubsequence("Return only JSON.", "<user_message>", "Which value?")
                .doesNotContain("blind-id");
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
