package com.jinloes.prpilot.ui;

import com.intellij.openapi.application.ApplicationManager;
import com.sun.net.httpserver.HttpServer;
import java.awt.Window;
import java.awt.event.HierarchyEvent;
import java.awt.event.HierarchyListener;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.beans.PropertyChangeListener;
import javax.swing.JComponent;
import javax.swing.SwingUtilities;
import org.cef.browser.CefBrowser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Owns webview server startup and browser repaint/bridge plumbing. */
final class WebviewBrowserController {
    private static final Logger log = LoggerFactory.getLogger(WebviewBrowserController.class);

    interface WindowSubscription {
        WindowSubscription NONE = () -> {};

        void unsubscribe();
    }

    @FunctionalInterface
    interface AncestorWindowWatcher {
        WindowSubscription watch(JComponent component, Runnable onWindowRestored);
    }

    static final AncestorWindowWatcher SWING_ANCESTOR_WINDOW_WATCHER =
            (component, onWindowRestored) -> {
                Window window = SwingUtilities.getWindowAncestor(component);
                if (window == null) {
                    return WindowSubscription.NONE;
                }
                WindowAdapter listener =
                        new WindowAdapter() {
                            @Override
                            public void windowActivated(WindowEvent event) {
                                onWindowRestored.run();
                            }

                            @Override
                            public void windowDeiconified(WindowEvent event) {
                                onWindowRestored.run();
                            }

                            @Override
                            public void windowGainedFocus(WindowEvent event) {
                                onWindowRestored.run();
                            }

                            @Override
                            public void windowStateChanged(WindowEvent event) {
                                onWindowRestored.run();
                            }
                        };
                window.addWindowListener(listener);
                window.addWindowFocusListener(listener);
                window.addWindowStateListener(listener);
                return () -> {
                    window.removeWindowListener(listener);
                    window.removeWindowFocusListener(listener);
                    window.removeWindowStateListener(listener);
                };
            };

    private final WebviewPanel panel;
    private Runnable repaintRecoveryCleanup = () -> {};

    WebviewBrowserController(WebviewPanel panel) {
        this.panel = panel;
    }

    void installRepaintListeners() {
        if (panel.browser == null) {
            return;
        }
        repaintRecoveryCleanup =
                installSurfaceRepaintRecovery(
                        panel.browser.getComponent(),
                        SWING_ANCESTOR_WINDOW_WATCHER,
                        this::scheduleLayoutRepaint);
    }

    void dispose() {
        Runnable cleanup = repaintRecoveryCleanup;
        repaintRecoveryCleanup = () -> {};
        cleanup.run();
    }

    /**
     * JCEF off-screen rendering blits only the latest frame's {@code dirtyRects} into its backing
     * {@code VolatileImage}. When Swing recreates or restores that surface (window activation,
     * deiconification, monitor/DPI change, or tab reveal), non-scrolled bands remain unpainted
     * until {@link CefBrowser#invalidate()} requests a full-viewport frame.
     */
    static Runnable installSurfaceRepaintRecovery(
            JComponent browserComponent,
            AncestorWindowWatcher windowWatcher,
            Runnable scheduleRepaint) {
        Runnable repaintIfShowing =
                () -> {
                    if (browserComponent.isShowing()) {
                        scheduleRepaint.run();
                    }
                };
        WindowSubscription[] windowSubscription = {
            windowWatcher.watch(browserComponent, repaintIfShowing)
        };
        HierarchyListener hierarchyListener =
                event -> {
                    long flags = event.getChangeFlags();
                    if ((flags
                                    & (HierarchyEvent.DISPLAYABILITY_CHANGED
                                            | HierarchyEvent.PARENT_CHANGED))
                            != 0) {
                        windowSubscription[0].unsubscribe();
                        windowSubscription[0] =
                                windowWatcher.watch(browserComponent, repaintIfShowing);
                    }
                    if ((flags & HierarchyEvent.SHOWING_CHANGED) != 0
                            && browserComponent.isShowing()) {
                        scheduleRepaint.run();
                    }
                };
        PropertyChangeListener graphicsConfigListener =
                event -> {
                    if (browserComponent.isShowing()) {
                        scheduleRepaint.run();
                    }
                };
        browserComponent.addHierarchyListener(hierarchyListener);
        browserComponent.addPropertyChangeListener("graphicsConfiguration", graphicsConfigListener);
        return () -> {
            browserComponent.removeHierarchyListener(hierarchyListener);
            browserComponent.removePropertyChangeListener(
                    "graphicsConfiguration", graphicsConfigListener);
            windowSubscription[0].unsubscribe();
            windowSubscription[0] = WindowSubscription.NONE;
        };
    }

    void startServerAndLoad() {
        HttpServer server = panel.resourceServer.tryStart();
        if (panel.isDisposedForHost()) {
            if (server != null) {
                server.stop(0);
            }
            return;
        }
        panel.resourceServer.adopt(server);
        if (server == null) {
            ApplicationManager.getApplication()
                    .invokeLater(
                            () -> {
                                if (!panel.isDisposedForHost()) {
                                    panel.browser.loadHTML(
                                            "<html><body style='color:#e8a030;"
                                                    + "background:#0a0805;"
                                                    + "font-family:monospace'>"
                                                    + "<p>Could not start webview server</p>"
                                                    + "</body></html>");
                                }
                            });
            return;
        }
        String url = "http://127.0.0.1:" + server.getAddress().getPort() + "/index.html";
        panel.webviewUrl = url;
        log.info("Loading webview from {}", url);
        ApplicationManager.getApplication()
                .invokeLater(
                        () -> {
                            if (!panel.isDisposedForHost()) {
                                panel.browser.loadURL(url);
                            }
                        });
    }

    void injectBridge(CefBrowser cefBrowser) {
        String js =
                "window.cefQuery = function(opts) { "
                        + panel.bridgeQuery.inject("opts.request")
                        + " };";
        cefBrowser.executeJavaScript(js, cefBrowser.getURL(), 0);
    }

    void scheduleLayoutRepaint() {
        var application = ApplicationManager.getApplication();
        if (application == null
                || panel.isDisposedForHost()
                || panel.browser == null
                || panel.layoutRepaintAlarm == null) {
            return;
        }
        application.invokeLater(
                () -> {
                    if (panel.isDisposedForHost()) {
                        return;
                    }
                    panel.layoutRepaintAlarm.cancelAllRequests();
                    panel.layoutRepaintAlarm.addRequest(
                            () -> {
                                if (panel.isDisposedForHost()) {
                                    return;
                                }
                                CefBrowser cefBrowser = panel.browser.getCefBrowser();
                                if (cefBrowser != null) {
                                    cefBrowser.invalidate();
                                }
                                panel.browser.getComponent().revalidate();
                                panel.browser.getComponent().repaint();
                                panel.browserPanel.revalidate();
                                panel.browserPanel.repaint();
                            },
                            WebviewPanel.LAYOUT_REPAINT_DELAY_MS);
                });
    }
}
