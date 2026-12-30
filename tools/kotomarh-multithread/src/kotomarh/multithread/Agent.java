package kotomarh.multithread;

import java.io.InputStream;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ForkJoinPool;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.jar.JarFile;

/**
 * Kotomarh Multithread — универсальный Java-агент для многопоточной настройки JVM.
 *
 * Подключается лаунчером через -javaagent:<jar> и работает на любой версии Minecraft
 * (vanilla, Fabric, Forge, NeoForge, старые и новые версии), потому что не ссылается
 * на классы Minecraft и не требует маппингов.
 *
 * Что делает агент:
 *  - задаёт число рабочих потоков ForkJoinPool.commonPool() и virtual-thread планировщика (Java 21+);
 *  - подменяет фабрику потоков commonPool на именованные потоки с чуть повышенным приоритетом;
 *  - аккуратно повышает приоритеты главных потоков игры и понижает приоритеты сетевых/фоновых;
 *  - добавляет в экран F3 Minecraft строку Kotomarh Multithread: сколько потоков JVM
 *    реально работает сейчас и сколько задач выполняется в пуле многопотока;
 *  - пишет короткий отчёт в <logDir>/logs/kotomarh-multithread.log.
 *
 * Честное ограничение: главный тик мира Minecraft остаётся однопоточным. Агент настраивает
 * параллелизм JVM и приоритеты потоков, а не переписывает генерацию чанков (для этого нужны
 * mixin-моды под конкретную версию и маппинги).
 */
public final class Agent {
    public static final String VERSION = "1.3.0";

    /**
     * Ключ в System.getProperties(), под которым лежит Supplier<String> со строкой для F3.
     * Трансформированный класс Minecraft не ссылается на классы агента напрямую: его
     * загрузчик (TransformingClassLoader / ModuleClassLoader) их не видит. Он читает
     * только JDK-объект Supplier через System.getProperties(), поэтому F3 работает
     * при любой изоляции загрузчиков.
     */
    static final String F3_LINE_KEY = "kotomarh.multithread.f3LineSupplier";

    private static final String P_PREFIX = "kotomarh.multithread.";
    private static final String P_THREADS = P_PREFIX + "threads";
    private static final String P_ENABLED = P_PREFIX + "enabled";
    private static final String P_LOG_DIR = P_PREFIX + "logDir";
    private static final String P_PRIORITIES = P_PREFIX + "priorityTuning";
    private static final String FJP_COMMON_PARALLELISM = "java.util.concurrent.ForkJoinPool.common.parallelism";
    private static final String FJP_COMMON_FACTORY = "java.util.concurrent.ForkJoinPool.common.threadFactory";
    private static final String FJP_FACTORY_CLASS = "kotomarh.multithread.PriorityForkJoinWorkerThreadFactory";
    private static final String VTS_PARALLELISM = "jdk.virtualThreadScheduler.parallelism";
    private static final String VTS_MAX_POOL = "jdk.virtualThreadScheduler.maxPoolSize";

    private static volatile Path logFile;
    private static final Object LOG_LOCK = new Object();
    private static volatile boolean logToStderr = false;

    private Agent() {
    }

    public static void premain(String agentArgs, Instrumentation inst) {
        try {
            run(agentArgs, inst);
        } catch (Throwable t) {
            try {
                System.err.println("[Kotomarh Multithread] Не удалось применить настройки: " + t);
            } catch (Throwable ignored) {
            }
        }
    }

    public static void agentmain(String agentArgs, Instrumentation inst) {
        premain(agentArgs, inst);
    }

    private static void run(String agentArgs, Instrumentation inst) {
        boolean enabled = !"false".equalsIgnoreCase(trim(System.getProperty(P_ENABLED, "true")));
        boolean priorityTuning = !"false".equalsIgnoreCase(trim(System.getProperty(P_PRIORITIES, "true")));
        int threads = resolveThreads(agentArgs);
        String logDir = trim(System.getProperty(P_LOG_DIR, ""));
        if (logDir.isEmpty()) logDir = trim(System.getProperty("user.dir", "."));

        System.setProperty(P_PREFIX + "active", enabled ? "true" : "false");
        System.setProperty(P_PREFIX + "agentVersion", VERSION);
        if (!enabled) {
            logToStderr = true;
            appendLine("[Kotomarh Multithread] v" + VERSION + ": отключён свойством " + P_ENABLED + "=false");
            return;
        }

        // Класс фабрики должен быть виден загрузчику ForkJoinPool. На Java 8 commonPool ищет
        // фабрику через bootstrap-загрузчик, поэтому добавляем туда только маленький jar
        // с одной фабрикой (он лежит внутри агента как META-INF/kotomarh/bootstrap.jar).
        if (inst != null) {
            InputStream in = null;
            try {
                in = Agent.class.getResourceAsStream("/META-INF/kotomarh/bootstrap.jar");
                if (in != null) {
                    Path tmp = Files.createTempFile("kotomarh-mt-bootstrap-", ".jar");
                    Files.copy(in, tmp, StandardCopyOption.REPLACE_EXISTING);
                    tmp.toFile().deleteOnExit();
                    inst.appendToBootstrapClassLoaderSearch(new JarFile(tmp.toFile()));
                }
            } catch (Throwable ignored) {
            } finally {
                if (in != null) {
                    try {
                        in.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }

        setIfAbsent(FJP_COMMON_PARALLELISM, String.valueOf(threads));
        setIfAbsent(FJP_COMMON_FACTORY, FJP_FACTORY_CLASS);
        setIfAbsent(VTS_PARALLELISM, String.valueOf(threads));
        setIfAbsent(VTS_MAX_POOL, String.valueOf(Math.max(256, threads * 4)));
        System.setProperty(P_PREFIX + "appliedThreads", String.valueOf(threads));

        initLogger(Paths.get(logDir));
        appendLine("[Kotomarh Multithread] v" + VERSION);
        appendLine("время запуска: " + new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(new Date()));
        appendLine("Java: " + System.getProperty("java.version", "?") + " (" + System.getProperty("java.vendor", "?") + "), VM: " + System.getProperty("java.vm.name", "?"));
        appendLine("ОС: " + System.getProperty("os.name", "?") + " " + System.getProperty("os.version", "?") + " (" + System.getProperty("os.arch", "?") + "), доступно процессоров: " + Runtime.getRuntime().availableProcessors());
        appendLine("Запрошено рабочих потоков: " + threads);
        appendLine(FJP_COMMON_PARALLELISM + "=" + System.getProperty(FJP_COMMON_PARALLELISM, "(не задано)"));
        appendLine(FJP_COMMON_FACTORY + "=" + System.getProperty(FJP_COMMON_FACTORY, "(не задано)"));
        appendLine(VTS_PARALLELISM + "=" + System.getProperty(VTS_PARALLELISM, "(не задано)") + " (используется только Java 21+)");
        appendCommonPoolStats();
        appendLine("Настройка приоритетов потоков: " + (priorityTuning ? "включена" : "выключена"));
        appendLine("Примечание: главный тик мира Minecraft остаётся однопоточным; агент настраивает параллелизм JVM и приоритеты потоков.");
        appendLine("F3-строка Kotomarh Multithread: " + (inst != null ? "включена (класс отладки определяется автоматически по строкам Java:/CPU:, без привязки к версии и загрузчику)" : "недоступна (нет Instrumentation)"));
        appendLine("F3-пояснение: «работает X из Y потоков» — потоки JVM в состоянии RUNNABLE прямо сейчас; «пул: A из N» — активные задачи ForkJoinPool.commonPool() из настроенных N. Загрузка чанков в Minecraft идёт своими потоками игры, а не через commonPool, поэтому пул может показывать 0.");

        if (inst != null) {
            try {
                System.getProperties().put(F3_LINE_KEY, new DebugLineSupplier());
                inst.addTransformer(new DebugOverlayTransformer(), false);
            } catch (Throwable t) {
                appendLine("F3: не удалось зарегистрировать трансформер: " + t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ": " + t.getMessage()));
            }
        }

        if (priorityTuning) startPriorityWatcher();
    }

    // ---------- Строка в F3 ----------

    /**
     * Прокси для F3: объект создаётся загрузчиком агента, а трансформированный класс
     * Minecraft вызывает get() через JDK-интерфейс java.util.function.Supplier.
     * Так трансформированный класс не ссылается на классы агента и не падает с
     * NoClassDefFoundError при изолированном загрузчике NeoForge/Forge/Fabric.
     */
    private static final class DebugLineSupplier implements java.util.function.Supplier<String> {
        @Override
        public String get() {
            try {
                return buildDebugLine();
            } catch (Throwable t) {
                return "Kotomarh Multithread: нет данных";
            }
        }
    }

    private static String buildDebugLine() {
        int active = -1;
        int parallelism = -1;
        try {
            ForkJoinPool pool = ForkJoinPool.commonPool();
            if (pool != null) {
                active = pool.getActiveThreadCount();
                parallelism = pool.getParallelism();
            }
        } catch (Throwable ignored) {
        }

        int configured = parallelism > 0 ? parallelism : readIntProperty(P_PREFIX + "appliedThreads", 0);
        if (configured <= 0) configured = readIntProperty(P_THREADS, 0);

        int[] counts = countJvmThreads();
        int working = counts[0];
        int total = counts[1];

        StringBuilder sb = new StringBuilder(96);
        sb.append("Kotomarh Multithread: ");
        if (total > 0) {
            sb.append("работает ").append(working).append(" из ").append(total).append(" потоков");
        } else {
            sb.append("не удалось посчитать потоки");
        }
        if (active >= 0 && configured > 0) {
            sb.append(" (пул: ").append(active).append(" из ").append(configured).append(')');
        } else if (configured > 0) {
            sb.append(" (настроено ").append(configured).append(" потоков)");
        }
        return sb.toString();
    }

    /** Возвращает [сколько потоков JVM сейчас реально выполняется (RUNNABLE), всего живых потоков]. */
    private static int[] countJvmThreads() {
        int working = 0;
        int total = 0;
        try {
            ThreadGroup root = Thread.currentThread().getThreadGroup();
            if (root != null) {
                while (root.getParent() != null) root = root.getParent();
                Thread[] threads = new Thread[Math.max(16, root.activeCount() + 16)];
                int count = root.enumerate(threads, true);
                for (int attempt = 0; attempt < 4 && count == threads.length; attempt++) {
                    threads = new Thread[threads.length * 2];
                    count = root.enumerate(threads, true);
                }
                for (int i = 0; i < count; i++) {
                    Thread t = threads[i];
                    if (t == null || !t.isAlive()) continue;
                    total++;
                    try {
                        String name = t.getName();
                        if (name != null && name.startsWith("Kotomarh-Multithread")) continue;
                        if (t.getState() == Thread.State.RUNNABLE) working++;
                    } catch (Throwable ignored) {
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return new int[] { working, total };
    }

    private static int readIntProperty(String key, int fallback) {
        try {
            String raw = trim(System.getProperty(key, ""));
            if (raw.isEmpty()) return fallback;
            return Integer.parseInt(raw);
        } catch (Throwable ignored) {
            return fallback;
        }
    }

    private static String trim(String s) {
        return s == null ? "" : s.trim();
    }

    private static int resolveThreads(String agentArgs) {
        String raw = trim(System.getProperty(P_THREADS, ""));
        if (raw.isEmpty() && agentArgs != null) {
            // На случай ручного запуска: -javaagent:jar=threads=6
            for (String part : agentArgs.split("[,;\\s]+")) {
                String p = part.trim();
                if (p.startsWith("threads=")) raw = p.substring("threads=".length()).trim();
            }
        }
        int value;
        if (raw.isEmpty()) {
            value = Math.max(2, Math.min(8, (int) Math.round(Runtime.getRuntime().availableProcessors() / 2.0)));
        } else {
            try {
                value = Integer.parseInt(raw);
            } catch (NumberFormatException e) {
                value = Math.max(2, Math.min(8, (int) Math.round(Runtime.getRuntime().availableProcessors() / 2.0)));
            }
        }
        return Math.max(1, Math.min(64, value));
    }

    private static void setIfAbsent(String key, String value) {
        // Не перетираем то, что пользователь мог задать сам в JVM-аргументах.
        if (System.getProperty(key) == null) System.setProperty(key, value);
    }

    private static void initLogger(Path baseDir) {
        Path logsDir = baseDir.resolve("logs");
        try {
            Files.createDirectories(logsDir);
            logFile = logsDir.resolve("kotomarh-multithread.log");
            synchronized (LOG_LOCK) {
                Files.write(logFile, new byte[0], StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
            }
        } catch (Throwable ignored) {
            // Запасной вариант — системная временная папка.
            try {
                Path tmpLogs = Paths.get(System.getProperty("java.io.tmpdir", ".")).resolve("kotomarh-multithread-logs");
                Files.createDirectories(tmpLogs);
                logFile = tmpLogs.resolve("kotomarh-multithread.log");
                synchronized (LOG_LOCK) {
                    Files.write(logFile, new byte[0], StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
                }
            } catch (Throwable t) {
                logFile = null;
                logToStderr = true;
            }
        }
    }

    static void appendLine(String text) {
        String line = "[" + new SimpleDateFormat("HH:mm:ss.SSS", Locale.ROOT).format(new Date()) + "] " + text + System.lineSeparator();
        if (logToStderr) {
            try {
                System.err.println("[Kotomarh Multithread] " + text);
            } catch (Throwable ignored) {
            }
        }
        Path file = logFile;
        if (file == null) return;
        synchronized (LOG_LOCK) {
            try {
                Files.write(file, line.getBytes(StandardCharsets.UTF_8), StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.APPEND);
            } catch (Throwable ignored) {
            }
        }
    }

    private static void appendCommonPoolStats() {
        try {
            Class<?> fjp = Class.forName("java.util.concurrent.ForkJoinPool");
            Method commonPool = fjp.getMethod("commonPool");
            Object pool = commonPool.invoke(null);
            Method getParallelism = fjp.getMethod("getParallelism");
            Method getPoolSize = fjp.getMethod("getPoolSize");
            Object parallelism = getParallelism.invoke(pool);
            Object poolSize = getPoolSize.invoke(pool);
            String factoryName = "?";
            try {
                java.lang.reflect.Field f = fjp.getDeclaredField("factory");
                f.setAccessible(true);
                Object factory = f.get(pool);
                if (factory != null) factoryName = factory.getClass().getName();
            } catch (Throwable ignored) {
            }
            if ("?".equals(factoryName)) factoryName = System.getProperty(FJP_COMMON_FACTORY, "?");
            appendLine("ForkJoinPool.commonPool: parallelism=" + parallelism + ", poolSize=" + poolSize + ", factory=" + factoryName);
        } catch (Throwable t) {
            appendLine("ForkJoinPool.commonPool: не удалось проверить (" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
        }
    }

    // ---------- Приоритеты потоков ----------

    private static final int PRIO_RENDER_SERVER = 8;
    private static final int PRIO_GAME_MAIN = 7;
    private static final int PRIO_NETTY_IO = 4;

    /** Возвращает целевой приоритет для известных потоков или -1, если поток не наш. */
    private static int targetPriority(String name) {
        if (name == null) return -1;
        if (name.equals("Render thread") || name.equals("Server thread")) return PRIO_RENDER_SERVER;
        if (name.equals("main") || name.equals("Client thread") || name.equals("Game thread")) return PRIO_GAME_MAIN;
        if (name.startsWith("Netty") || name.startsWith("IO-Worker")) return PRIO_NETTY_IO;
        return -1;
    }

    private static void startPriorityWatcher() {
        try {
            Thread watcher = new Thread(new Runnable() {
                @Override
                public void run() {
                    watchLoop();
                }
            }, "Kotomarh-Multithread-Watcher");
            watcher.setDaemon(true);
            watcher.setPriority(Thread.MIN_PRIORITY + 2);
            watcher.start();
        } catch (Throwable t) {
            appendLine("Не удалось запустить наблюдатель приоритетов: " + t);
        }
    }

    private static void watchLoop() {
        AtomicInteger iteration = new AtomicInteger(0);
        while (true) {
            try {
                long sleep = iteration.get() < 150 ? 400L : 2000L;
                Thread.sleep(sleep);
                iteration.incrementAndGet();
                applyPriorities();
            } catch (InterruptedException e) {
                return;
            } catch (Throwable ignored) {
                // Наблюдатель никогда не должен ронять игру.
            }
        }
    }

    private static void applyPriorities() {
        Set<Thread> threads;
        try {
            threads = Thread.getAllStackTraces().keySet();
        } catch (Throwable t) {
            return;
        }
        for (Thread t : threads) {
            try {
                if (t == null || t == Thread.currentThread()) continue;
                if (!t.isAlive()) continue;
                String name = t.getName();
                if (name == null || name.startsWith("Kotomarh-")) continue;
                int target = targetPriority(name);
                if (target < 0) continue;
                int old = t.getPriority();
                if (old == target) continue;
                t.setPriority(target);
                appendLine("приоритет: " + name + ": " + old + " -> " + target);
            } catch (Throwable ignored) {
                // SecurityException и подобное просто пропускаем.
            }
        }
    }
}
