package com.jinloes.prpilot.ui;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.awt.Container;
import java.awt.event.HierarchyEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import javax.swing.JPanel;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class WebviewBrowserControllerTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static final class ShowingPanel extends JPanel {
        boolean showing;

        @Override
        public boolean isShowing() {
            return showing;
        }

        void fireGraphicsConfigurationChange() {
            firePropertyChange("graphicsConfiguration", "old-gc", "new-gc");
        }
    }

    private static final class FakeWindowWatcher
            implements WebviewBrowserController.AncestorWindowWatcher {
        final List<FakeSubscription> subscriptions = new ArrayList<>();

        @Override
        public WebviewBrowserController.WindowSubscription watch(
                javax.swing.JComponent component, Runnable onWindowRestored) {
            FakeSubscription subscription = new FakeSubscription(onWindowRestored);
            subscriptions.add(subscription);
            return subscription;
        }

        static final class FakeSubscription implements WebviewBrowserController.WindowSubscription {
            final Runnable onWindowRestored;
            boolean unsubscribed;

            FakeSubscription(Runnable onWindowRestored) {
                this.onWindowRestored = onWindowRestored;
            }

            @Override
            public void unsubscribe() {
                unsubscribed = true;
            }
        }
    }

    @Nested
    class InstallSurfaceRepaintRecovery {

        @Test
        void schedulesRepaintOnShowingRevealAndGraphicsConfigurationChangesOnlyWhileShowing() {
            ShowingPanel component = new ShowingPanel();
            Container parent = new JPanel();
            FakeWindowWatcher windowWatcher = new FakeWindowWatcher();
            AtomicInteger repaints = new AtomicInteger();

            Runnable cleanup =
                    WebviewBrowserController.installSurfaceRepaintRecovery(
                            component, windowWatcher, repaints::incrementAndGet);

            component.showing = false;
            component.dispatchEvent(
                    new HierarchyEvent(
                            component,
                            HierarchyEvent.HIERARCHY_CHANGED,
                            component,
                            parent,
                            HierarchyEvent.SHOWING_CHANGED));
            component.fireGraphicsConfigurationChange();
            assertThat(repaints).hasValue(0);

            component.showing = true;
            component.dispatchEvent(
                    new HierarchyEvent(
                            component,
                            HierarchyEvent.HIERARCHY_CHANGED,
                            component,
                            parent,
                            HierarchyEvent.SHOWING_CHANGED));
            assertThat(repaints).hasValue(1);

            component.fireGraphicsConfigurationChange();
            assertThat(repaints).hasValue(2);

            cleanup.run();
            component.dispatchEvent(
                    new HierarchyEvent(
                            component,
                            HierarchyEvent.HIERARCHY_CHANGED,
                            component,
                            parent,
                            HierarchyEvent.SHOWING_CHANGED));
            component.fireGraphicsConfigurationChange();
            assertThat(repaints).hasValue(2);
        }

        @Test
        void rebindsAncestorWindowAcrossHierarchyChangesAndUnsubscribesOnCleanup() {
            ShowingPanel component = new ShowingPanel();
            Container parent = new JPanel();
            FakeWindowWatcher windowWatcher = new FakeWindowWatcher();
            AtomicInteger repaints = new AtomicInteger();

            Runnable cleanup =
                    WebviewBrowserController.installSurfaceRepaintRecovery(
                            component, windowWatcher, repaints::incrementAndGet);

            assertThat(windowWatcher.subscriptions).hasSize(1);
            FakeWindowWatcher.FakeSubscription firstWindow = windowWatcher.subscriptions.get(0);

            component.showing = false;
            firstWindow.onWindowRestored.run();
            assertThat(repaints).hasValue(0);

            component.showing = true;
            firstWindow.onWindowRestored.run();
            assertThat(repaints).hasValue(1);

            component.dispatchEvent(
                    new HierarchyEvent(
                            component,
                            HierarchyEvent.HIERARCHY_CHANGED,
                            component,
                            parent,
                            HierarchyEvent.PARENT_CHANGED));
            assertThat(firstWindow.unsubscribed).isTrue();
            assertThat(windowWatcher.subscriptions).hasSize(2);

            FakeWindowWatcher.FakeSubscription secondWindow = windowWatcher.subscriptions.get(1);
            assertThat(secondWindow.unsubscribed).isFalse();
            secondWindow.onWindowRestored.run();
            assertThat(repaints).hasValue(2);

            cleanup.run();
            assertThat(secondWindow.unsubscribed).isTrue();
        }
    }

    @Nested
    class HeadlessBrowserController {

        @Test
        void safelyNoOpsLayoutRepaintAndDisposalWhenBrowserIsAbsent() throws Exception {
            var fixture = new WebviewPanelFixture();
            AtomicBoolean called = new AtomicBoolean();

            assertThatCode(
                            () -> {
                                new WebviewBrowserController(fixture.panel)
                                        .installRepaintListeners();
                                fixture.panel.scheduleWebviewLayoutRepaint();
                                fixture.panel.handleIncoming(
                                        MAPPER.writeValueAsString(
                                                MAPPER.createObjectNode()
                                                        .put("protocolVersion", 1)
                                                        .put("type", "webviewLayoutChanged")
                                                        .put(
                                                                "reason",
                                                                "review-state:draftPresent")));
                                fixture.panel.dispose();
                                called.set(true);
                            })
                    .doesNotThrowAnyException();
            assertThat(called).isTrue();
        }
    }
}
