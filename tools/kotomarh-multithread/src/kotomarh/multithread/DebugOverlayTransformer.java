package kotomarh.multithread;

import java.lang.instrument.ClassFileTransformer;
import java.security.ProtectionDomain;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.TypeInsnNode;

/**
 * Добавляет строку Kotomarh Multithread в отладочный экран F3 Minecraft.
 *
 * Класс и метод ищутся без привязки к версии игры, загрузчику и маппингам:
 * берётся класс, в константах которого есть строка "Java: ", а в нём — метод
 * с возвращаемым типом java.util.List, который собирает список строк отладки
 * (содержит "Java: " и, как правило, "CPU: "). Перед каждым ARETURN такого
 * метода добавляется код, который берёт Supplier<String> из System.getProperties()
 * и дописывает его живую строку в список. Трансформированный класс Minecraft
 * ссылается ТОЛЬКО на классы JDK (System, Properties, Supplier, List), а не на
 * классы агента: иначе изолированный загрузчик NeoForge/Forge/Fabric не находит
 * kotomarh.multithread.Agent и игра падает с NoClassDefFoundError при нажатии F3.
 * Метод вызывается при каждой отрисовке F3, поэтому цифры обновляются в реальном времени.
 */
final class DebugOverlayTransformer implements ClassFileTransformer {
    private static final String F3_LINE_KEY = Agent.F3_LINE_KEY;
    private static final String JAVA_PREFIX = "Java: ";
    private static final byte[] JAVA_PREFIX_BYTES = new byte[] {'J', 'a', 'v', 'a', ':', ' '};

    private volatile boolean injectedLogged = false;

    @Override
    public byte[] transform(ClassLoader loader, String className, Class<?> classBeingRedefined, ProtectionDomain protectionDomain, byte[] classfileBuffer) {
        try {
            if (className == null || classfileBuffer == null) return null;
            // Служебные классы агента и ASM не трогаем (и не провоцируем рекурсию).
            if (className.startsWith("kotomarh/multithread/") || className.startsWith("org/objectweb/asm/") || className.startsWith("java/") || className.startsWith("javax/") || className.startsWith("jdk/") || className.startsWith("sun/")) {
                return null;
            }
            // Быстрый фильтр по сырым байтам: в константах класса должна быть строка "Java: ".
            if (!containsBytes(classfileBuffer, JAVA_PREFIX_BYTES)) return null;

            ClassReader reader = new ClassReader(classfileBuffer);
            ClassNode cn = new ClassNode();
            reader.accept(cn, 0);

            MethodNode best = null;
            int bestScore = -1;
            for (MethodNode mn : cn.methods) {
                if (mn == null || mn.instructions == null) continue;
                if (mn.name == null || mn.name.startsWith("<")) continue;
                if (!"()Ljava/util/List;".equals(mn.desc)) continue;
                if (alreadyInjected(mn)) continue;

                boolean hasJava = false;
                boolean hasCpu = false;
                for (AbstractInsnNode insn = mn.instructions.getFirst(); insn != null; insn = insn.getNext()) {
                    if (!(insn instanceof LdcInsnNode)) continue;
                    Object cst = ((LdcInsnNode) insn).cst;
                    if (!(cst instanceof String)) continue;
                    String s = (String) cst;
                    if (s.startsWith(JAVA_PREFIX)) hasJava = true;
                    else if (s.startsWith("CPU: ")) hasCpu = true;
                }
                if (!hasJava) continue;
                int score = 1 + (hasCpu ? 1 : 0);
                if (score > bestScore) {
                    bestScore = score;
                    best = mn;
                }
            }
            if (best == null) return null;

            int patched = 0;
            for (AbstractInsnNode insn = best.instructions.getFirst(); insn != null; insn = insn.getNext()) {
                if (insn.getOpcode() != Opcodes.ARETURN) continue;
                // Список уже лежит на стеке (возвращаемое значение). Дублируем его,
                // получаем Supplier<String> из системных свойств и добавляем строку:
                // [List] -> [List, List] -> [List, List, Supplier] -> [List, List, String]
                // -> List.add(String) -> [List, boolean] -> [List].
                // Никаких ссылок на классы агента — только JDK.
                best.instructions.insertBefore(insn, new InsnNode(Opcodes.DUP));
                best.instructions.insertBefore(insn, new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/System", "getProperties", "()Ljava/util/Properties;", false));
                best.instructions.insertBefore(insn, new LdcInsnNode(F3_LINE_KEY));
                best.instructions.insertBefore(insn, new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/util/Properties", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", false));
                best.instructions.insertBefore(insn, new TypeInsnNode(Opcodes.CHECKCAST, "java/util/function/Supplier"));
                best.instructions.insertBefore(insn, new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", true));
                best.instructions.insertBefore(insn, new TypeInsnNode(Opcodes.CHECKCAST, "java/lang/String"));
                best.instructions.insertBefore(insn, new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/List", "add", "(Ljava/lang/Object;)Z", true));
                best.instructions.insertBefore(insn, new InsnNode(Opcodes.POP));
                patched++;
            }
            if (patched == 0) return null;

            ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_MAXS);
            cn.accept(writer);
            if (!injectedLogged) {
                injectedLogged = true;
                Agent.appendLine("F3: строка Kotomarh Multithread добавлена в " + className.replace('/', '.') + "." + best.name + "() (точек возврата: " + patched + ")");
            }
            return writer.toByteArray();
        } catch (Throwable t) {
            try {
                Agent.appendLine("F3: не удалось добавить строку в " + (className == null ? "?" : className.replace('/', '.')) + ": " + t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ": " + t.getMessage()));
            } catch (Throwable ignored) {
            }
            return null;
        }
    }

    private static boolean alreadyInjected(MethodNode mn) {
        for (AbstractInsnNode insn = mn.instructions.getFirst(); insn != null; insn = insn.getNext()) {
            if (insn instanceof LdcInsnNode && F3_LINE_KEY.equals(((LdcInsnNode) insn).cst)) return true;
        }
        return false;
    }

    private static boolean containsBytes(byte[] data, byte[] needle) {
        if (data == null || needle == null || needle.length == 0 || data.length < needle.length) return false;
        byte first = needle[0];
        int limit = data.length - needle.length;
        outer:
        for (int i = 0; i <= limit; i++) {
            if (data[i] != first) continue;
            for (int j = 1; j < needle.length; j++) {
                if (data[i + j] != needle[j]) continue outer;
            }
            return true;
        }
        return false;
    }
}
