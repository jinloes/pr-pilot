package com.jinloes.prpilot.ui;

import com.intellij.openapi.application.Application;
import com.intellij.openapi.application.ApplicationManager;
import com.jinloes.prpilot.engine.GitHubEngineApi;
import com.jinloes.prpilot.services.IntellijGitHubService;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Supplier;

/**
 * The IDE services a headless {@link WebviewPanel} needs; closing restores the real application.
 */
final class FakeIde implements AutoCloseable {
    private final Application previous = ApplicationManager.getApplication();

    /** Runs {@code invokeLater} at once and hands pooled work to {@code pool}. */
    FakeIde(Map<Class<?>, Object> services, Executor pool) {
        ApplicationManager.setApplication(
                proxy(
                        Application.class,
                        (proxy, method, args) ->
                                switch (method.getName()) {
                                    case "getService" -> services.get(args[0]);
                                    case "invokeLater" -> run(args[0], Runnable::run);
                                    case "executeOnPooledThread" -> run(args[0], pool);
                                    case "isUnitTestMode" -> true;
                                    case "toString" -> "fake-ide";
                                    default ->
                                            throw new AssertionError(
                                                    "Unexpected application call " + method);
                                }));
    }

    private static Object run(Object task, Executor executor) {
        executor.execute((Runnable) task);
        return CompletableFuture.completedFuture(null);
    }

    @SuppressWarnings("unchecked")
    static <T> T proxy(Class<T> type, InvocationHandler handler) {
        return (T) Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, handler);
    }

    static IntellijGitHubService gitHub(InvocationHandler engine) throws Exception {
        var constructor =
                IntellijGitHubService.class.getDeclaredConstructor(
                        GitHubEngineApi.class, Supplier.class);
        constructor.setAccessible(true);
        return constructor.newInstance(
                proxy(GitHubEngineApi.class, engine),
                (Supplier<String>) () -> "https://github.com");
    }

    @Override
    public void close() {
        ApplicationManager.setApplication(previous);
    }
}
