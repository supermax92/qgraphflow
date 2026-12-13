import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.TreePath;
import com.sun.source.util.TreePathScanner;
import com.sun.source.util.Trees;
import java.io.*;
import java.net.URI;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.regex.Pattern;
import javax.tools.*;

import static java.nio.charset.StandardCharsets.UTF_8;

/** Java 17 syntax only. Never look up project files, run processors or attribute code. */
public final class CallProbe extends TreePathScanner<Void, Void> {
    private static final class Source extends SimpleJavaFileObject {
        private final String text;

        Source(int id, String text) {
            super(URI.create("mem:///f" + id + ".java"), Kind.SOURCE);
            this.text = text;
        }

        @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return text; }
    }

    public static void main(String[] args) throws IOException {
        boolean impact = args.length == 1 && args[0].equals("--impact");
        if (args.length > 0 && !impact) throw new IllegalArgumentException("Unknown probe mode");
        var compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            System.err.println("JDK_UNAVAILABLE");
            System.exit(1);
        }
        try (var input = new BufferedReader(new InputStreamReader(System.in, UTF_8));
             var files = compiler.getStandardFileManager(null, Locale.ROOT, UTF_8)) {
            int version = Runtime.version().feature();
            System.out.println(impact ? json("v", 1, "kind", "start", "javaVersion", version, "impact", true)
                    : json("v", 1, "kind", "start", "javaVersion", version));
            int id = 0;
            for (String row; (row = input.readLine()) != null; id++) {
                if (!row.startsWith(id + "\t")) throw new IOException("Invalid file id");
                var text = new String(Base64.getDecoder().decode(row.substring(row.indexOf('\t') + 1)), UTF_8);
                // Separate parse tasks also isolate javac's diagnostic limit between files.
                var diagnostic = new DiagnosticCollector<JavaFileObject>();
                var task = (JavacTask) compiler.getTask(null, files, diagnostic,
                        List.of("-proc:none", "-implicit:none", "--release", "17"), null, List.of(new Source(id, text)));
                var unit = task.parse().iterator().next();
                var failure = diagnostic.getDiagnostics().stream().filter(d -> d.getKind() == Diagnostic.Kind.ERROR).findFirst();
                int count = 1;
                if (failure.isPresent()) {
                    var error = failure.get();
                    System.out.println(json("v", 1, "id", id, "kind", "error",
                            "code", error.getCode(), "line", Math.max(error.getLineNumber(), 0)));
                } else {
                    var probe = new CallProbe(id, text, unit, Trees.instance(task).getSourcePositions(), impact);
                    probe.scan(unit, null);
                    count = probe.count;
                }
                System.out.println(json("v", 1, "id", id, "kind", "end", "count", count));
            }
        }
    }

    private final int id;
    private final boolean impact;
    private final String text;
    private final CompilationUnitTree unit;
    private final SourcePositions positions;
    private final Set<String> imports = new LinkedHashSet<>();
    private boolean wildcardImport;
    private final Set<String> fileNames = new HashSet<>();
    private final Set<String> memberNames = new HashSet<>();
    private Set<String> classNames, hidden;
    private Map<String, VariableTree> locals;
    private String owner;
    private MethodTree caller;
    private int count;

    private CallProbe(int id, String text, CompilationUnitTree unit, SourcePositions positions, boolean impact) {
        this.id = id;
        this.impact = impact;
        this.text = text;
        this.unit = unit;
        this.positions = positions;
        for (var imp : unit.getImports()) {
            String type = imp.getQualifiedIdentifier().toString();
            if (imp.isStatic()) fileNames.add(simple(type));
            else if (type.endsWith(".*")) wildcardImport = true;
            else imports.add(type);
        }
        for (var decl : unit.getTypeDecls()) {
            if (decl instanceof ClassTree type) {
                fileNames.add(type.getSimpleName().toString());
                collectMembers(type);
            }
        }
    }

    private void collectMembers(ClassTree type) {
        for (var member : type.getMembers()) {
            if (member instanceof ClassTree inner) {
                memberNames.add(inner.getSimpleName().toString());
                collectMembers(inner);
            }
        }
    }

    private static String simple(String type) { return type.substring(type.lastIndexOf('.') + 1); }
    private int start(Tree t) { return (int) positions.getStartPosition(unit, t); }
    private int end(Tree t) { return (int) positions.getEndPosition(unit, t); }
    private long line(int offset) { return unit.getLineMap().getLineNumber(offset); }
    // Like snapshot.text offsets, columns count UTF-16 units, without expanding tabs.
    private long column(int offset) { return offset - unit.getLineMap().getStartPosition(line(offset)) + 1; }

    private void emit(String kind, int from, int to, Object... pairs) {
        if (from < 0 || to <= from || to > text.length()) {
            // An unlocatable subtree could intersect any call site in this file.
            kind = "gap";
            from = 0;
            to = text.stripTrailing().length();
            if (to == 0) return;
            pairs = new Object[0];
        }
        var fields = new ArrayList<Object>(List.of("v", 1, "id", id, "kind", kind,
                "line", line(from), "column", column(from), "endLine", line(to - 1), "endColumn", column(to - 1)));
        Collections.addAll(fields, pairs);
        System.out.println(json(fields.toArray()));
        count++;
    }

    private Void gap(Tree t) {
        emit("gap", start(t), end(t));
        return null;
    }

    // Extra syntax fields are sent only to the impact analyzer, preserving the call-check protocol.
    private void extended(String kind, int from, int to, String key, Object value, Object... pairs) {
        if (impact) {
            pairs = Arrays.copyOf(pairs, pairs.length + 2);
            pairs[pairs.length - 2] = key;
            pairs[pairs.length - 1] = value;
        }
        emit(kind, from, to, pairs);
    }

    private static String digest(String syntax) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(syntax.getBytes(UTF_8)));
        } catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    // Match only after the AST modifiers; a comment or annotation is not a type-name anchor.
    private static final String TRIVIA = "(?:\\s++|//[^\\r\\n]*+|/\\*.*?\\*/)*+";
    @Override public Void visitClass(ClassTree type, Void unused) {
        String name = type.getSimpleName().toString();
        if (getCurrentPath().getParentPath().getLeaf() != unit) {
            hidden.add(name);
            return gap(type);
        }
        if (type.getKind() != Tree.Kind.CLASS && type.getKind() != Tree.Kind.INTERFACE) return gap(type);
        int from = Math.max(start(type), end(type.getModifiers()));
        if (from < 0 || end(type) <= from) return gap(type);
        var header = Pattern.compile(TRIVIA + "(?:class|interface)" + TRIVIA + "(" + Pattern.quote(name) + ")",
                Pattern.DOTALL).matcher(text).region(from, end(type));
        if (!header.lookingAt()) return gap(type);
        owner = (unit.getPackageName() == null ? "" : unit.getPackageName() + ".") + name;
        classNames = new HashSet<>(fileNames);
        // Inherited member types can hide imports or package prefixes. Without binding
        // supertypes, conservatively exclude all possible member names in this unit.
        if (type.getExtendsClause() != null || !type.getImplementsClause().isEmpty()) classNames.addAll(memberNames);
        for (var param : type.getTypeParameters()) classNames.add(param.getName().toString());
        for (var member : type.getMembers()) {
            if (member instanceof ClassTree inner) classNames.add(inner.getSimpleName().toString());
        }
        hidden = classNames;
        Tree parent = type.getExtendsClause();
        String base = impact && parent != null ? declaredType(parent) : null;
        if (impact && base == null && !wildcardImport && parent instanceof IdentifierTree identifier) {
            String simple = identifier.getName().toString();
            if (!hidden.contains(simple) && !hidden.contains("*") && imports.stream().noneMatch(t -> simple(t).equals(simple))) {
                base = (unit.getPackageName() == null ? "" : unit.getPackageName() + ".") + simple;
            }
        }
        extended("type", header.start(1), end(type), "parent", base, "type", owner, "imports", imports);
        for (var member : type.getMembers()) {
            if (member instanceof MethodTree method && method.getReturnType() != null) scan(method, null);
            else if (member instanceof VariableTree field) {
                if (field.getInitializer() != null) gap(field.getInitializer());
            } else if (member instanceof ClassTree || member instanceof MethodTree || member instanceof BlockTree) gap(member);
        }
        return null;
    }

    @Override public Void visitMethod(MethodTree method, Void unused) {
        caller = method;
        hidden = new HashSet<>(classNames);
        for (var param : method.getTypeParameters()) hidden.add(param.getName().toString());
        var parameters = method.getParameters();
        boolean varargs = false;
        if (!parameters.isEmpty()) {
            var last = parameters.get(parameters.size() - 1);
            if (start(last) < 0 || end(last) <= start(last)) return gap(method);
            // The public Tree API represents varargs as an array. Escaped dots are uncertain too.
            String param = text.substring(start(last), end(last));
            varargs = param.contains("...") || param.contains("\\u");
        }
        String signature = impact ? digest(parameters.stream().map(p -> p.getType().toString()).toList().toString()) : null;
        extended("method", start(method.getReturnType()), end(method), "signature", signature, "owner", owner,
                "method", method.getName(), "arity", parameters.size(), "varargs", varargs);
        return scan(method.getBody(), null);
    }

    @Override public Void visitLambdaExpression(LambdaExpressionTree lambda, Void unused) { return gap(lambda); }

    @Override public Void visitTry(TryTree statement, Void unused) {
        if (!impact) return super.visitTry(statement, unused);
        // Calls inside catch/finally are not downstream effects of the normal path.
        scan(statement.getResources(), unused);
        return scan(statement.getBlock(), unused);
    }

    @Override public Void visitIf(IfTree guard, Void unused) {
        if (impact && guard.getElseStatement() == null) {
            StatementTree then = guard.getThenStatement();
            if (then instanceof BlockTree b && b.getStatements().size() == 1) then = b.getStatements().get(0);
            var parent = getCurrentPath().getParentPath();
            if (then instanceof ThrowTree stop && parent.getLeaf() instanceof BlockTree block) {
                var container = parent.getParentPath().getLeaf();
                if (container instanceof TryTree t && block == t.getBlock()) guard(guard, stop, block, t);
                else if (container == caller) guard(guard, stop, block, null);
            }
        }
        return super.visitIf(guard, unused);
    }

    private void guard(IfTree guard, ThrowTree stop, BlockTree block, TryTree enclosing) {
        String exception = null;
        if (stop.getExpression() instanceof NewClassTree creation
                && creation.getIdentifier() instanceof IdentifierTree type) exception = type.getName().toString();
        var handlers = new ArrayList<List<Long>>();
        if (enclosing != null) for (var handler : enclosing.getCatches()) {
            long returned = 0;
            for (var statement : handler.getBlock().getStatements()) {
                if (statement instanceof ReturnTree) { returned = line(start(statement)); break; }
            }
            handlers.add(List.of(line(start(handler)), line(end(handler) - 1), returned));
        }
        emit("guard", start(guard), end(guard), "owner", owner, "method", caller.getName(),
                "arity", caller.getParameters().size(), "callerLine", line(start(caller.getReturnType())),
                "scope", enclosing == null ? "method" : "try", "throwLine", line(start(stop)),
                "exception", exception, "conditionHash", digest(guard.getCondition().toString()),
                "blockEndLine", line(end(block) - 1), "blockEndColumn", column(end(block) - 1), "handlers", handlers);
    }

    @Override public Void visitBlock(BlockTree block, Void unused) {
        var previous = locals;
        locals = new HashMap<>();
        for (var statement : block.getStatements()) {
            scan(statement, null);
            if (statement instanceof VariableTree variable) {
                String name = variable.getName().toString();
                locals.put(name, locals.containsKey(name) ? null : variable);
            }
        }
        locals = previous;
        return null;
    }

    private VariableTree local(String name) {
        TreePath statement = getCurrentPath();
        while (statement.getParentPath() != null && !(statement.getParentPath().getLeaf() instanceof BlockTree)) {
            statement = statement.getParentPath();
        }
        return switch (statement.getLeaf().getKind()) {
            case EXPRESSION_STATEMENT, RETURN, VARIABLE -> locals.get(name);
            default -> null;
        };
    }

    private String declaredType(Tree type) {
        Tree prefix = type;
        while (prefix instanceof MemberSelectTree member) prefix = member.getExpression();
        if (!(prefix instanceof IdentifierTree identifier)) return null;
        String first = identifier.getName().toString();
        if (hidden.contains(first) || hidden.contains("*")) return null;
        // A qualified spelling starting with an imported type might be a nested class.
        var candidates = imports.stream().filter(t -> simple(t).equals(first)).toList();
        if (type instanceof MemberSelectTree) return !wildcardImport && candidates.isEmpty() ? type.toString() : null;
        return candidates.size() == 1 ? candidates.get(0) : null;
    }

    @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
        var select = call.getMethodSelect();
        String method;
        String receiver = null, receiverType = null;
        Long declarationLine = null;
        if (select instanceof MemberSelectTree member) {
            method = member.getIdentifier().toString();
            if (member.getExpression() instanceof IdentifierTree identifier) {
                receiver = identifier.getName().toString();
                var local = local(receiver);
                if (local != null && start(local) >= 0) {
                    declarationLine = line(start(local));
                    receiverType = declaredType(local.getType());
                }
            }
        } else if (select instanceof IdentifierTree identifier) method = identifier.getName().toString();
        else return gap(call);
        extended("call", start(call), end(call), "implicit", select instanceof IdentifierTree,
                "owner", owner, "caller", caller.getName(),
                "callerArity", caller.getParameters().size(), "callerLine", line(start(caller.getReturnType())),
                "method", method, "arity", call.getArguments().size(), "receiver", receiver,
                "receiverType", receiverType, "declarationLine", declarationLine);
        return super.visitMethodInvocation(call, unused);
    }

    private static String value(Object value) {
        if (value == null || value instanceof Number || value instanceof Boolean) return String.valueOf(value);
        if (value instanceof Collection<?> list) {
            var array = new StringJoiner(",", "[", "]");
            for (Object item : list) array.add(value(item));
            return array.toString();
        }
        var escaped = new StringBuilder("\"");
        for (char c : value.toString().toCharArray()) {
            if (c == '"' || c == '\\') escaped.append('\\').append(c);
            else if (c < 32) escaped.append(String.format("\\u%04x", (int) c));
            else escaped.append(c);
        }
        return escaped.append('"').toString();
    }

    private static String json(Object... pairs) {
        var result = new StringJoiner(",", "{", "}");
        for (int i = 0; i < pairs.length; i += 2) result.add(value(pairs[i]) + ":" + value(pairs[i + 1]));
        return result.toString();
    }
}
