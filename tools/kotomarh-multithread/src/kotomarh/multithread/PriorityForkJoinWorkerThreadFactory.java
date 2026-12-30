package kotomarh.multithread;

import java.util.concurrent.ForkJoinPool;
import java.util.concurrent.ForkJoinWorkerThread;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Фабрика рабочих потоков для ForkJoinPool.commonPool().
 * Даёт потокам понятные имена и чуть повышенный приоритет (NORM_PRIORITY + 1).
 * Класс не зависит от версии Minecraft и загрузчика модов.
 */
public final class PriorityForkJoinWorkerThreadFactory implements ForkJoinPool.ForkJoinWorkerThreadFactory {
    private static final AtomicInteger SEQ = new AtomicInteger(0);

    public PriorityForkJoinWorkerThreadFactory() {
    }

    @Override
    public ForkJoinWorkerThread newThread(ForkJoinPool pool) {
        try {
            WorkerThread worker = new WorkerThread(pool, "Kotomarh-MT-worker-" + SEQ.incrementAndGet());
            worker.setDaemon(true);
            worker.setPriority(Math.min(Thread.MAX_PRIORITY, Thread.NORM_PRIORITY + 1));
            return worker;
        } catch (Throwable t) {
            return null;
        }
    }

    private static final class WorkerThread extends ForkJoinWorkerThread {
        WorkerThread(ForkJoinPool pool, String name) {
            super(pool);
            setName(name);
        }
    }
}
