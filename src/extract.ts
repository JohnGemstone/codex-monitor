import { parse } from "acorn";
import { simple } from "acorn-walk";
import type { ExtractedInvocation } from "./types.js";

type AstNode = Record<string, any>;

function propertyName(node: AstNode): string | null {
  if (!node) return null;
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

function evaluateStatic(node: AstNode | undefined, bindings: Map<string, unknown>): unknown {
  if (!node) return undefined;
  switch (node.type) {
    case "Literal":
      return node.value;
    case "TemplateLiteral":
      if (node.expressions.length > 0) return undefined;
      return node.quasis.map((part: AstNode) => part.value.cooked ?? part.value.raw).join("");
    case "Identifier":
      return bindings.get(node.name as string);
    case "ArrayExpression": {
      const values = node.elements.map((element: AstNode) => evaluateStatic(element, bindings));
      return values.some((value: unknown) => value === undefined) ? undefined : values;
    }
    case "ObjectExpression": {
      const result: Record<string, unknown> = {};
      for (const property of node.properties as AstNode[]) {
        if (property.type !== "Property" || property.computed) return undefined;
        const key = propertyName(property.key);
        const value = evaluateStatic(property.value, bindings);
        if (!key || value === undefined) return undefined;
        result[key] = value;
      }
      return result;
    }
    case "UnaryExpression": {
      const value = evaluateStatic(node.argument, bindings);
      if (node.operator === "-" && typeof value === "number") return -value;
      if (node.operator === "+" && typeof value === "number") return value;
      if (node.operator === "!" && value !== undefined) return !value;
      return undefined;
    }
    default:
      return undefined;
  }
}

function commandValue(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
  return null;
}

export function extractInvocations(source: string): ExtractedInvocation[] {
  let program: AstNode;
  try {
    program = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as AstNode;
  } catch {
    return [{ tool: "exec_command", command: null, cwd: null, sessionId: null, input: null, unresolvedSource: source }];
  }

  const bindings = new Map<string, unknown>();
  simple(program as any, {
    VariableDeclarator(node: AstNode) {
      if (node.id?.type !== "Identifier" || !node.init) return;
      const value = evaluateStatic(node.init, bindings);
      if (value !== undefined) bindings.set(node.id.name as string, value);
    },
  });

  const invocations: ExtractedInvocation[] = [];
  simple(program as any, {
    CallExpression(node: AstNode) {
      if (node.callee?.type !== "MemberExpression") return;
      const tool = propertyName(node.callee.property);
      if (tool !== "exec_command" && tool !== "write_stdin") return;
      const argument = evaluateStatic(node.arguments?.[0], bindings);
      if (!argument || typeof argument !== "object" || Array.isArray(argument)) {
        invocations.push({ tool, command: null, cwd: null, sessionId: null, input: null, unresolvedSource: source.slice(node.start, node.end) });
        return;
      }
      const values = argument as Record<string, unknown>;
      const input = typeof values.chars === "string" ? values.chars : null;
      const sessionId = typeof values.session_id === "number" || typeof values.session_id === "string"
        ? String(values.session_id)
        : null;
      invocations.push({
        tool,
        command: commandValue(values.cmd ?? values.command),
        cwd: typeof (values.workdir ?? values.cwd) === "string" ? String(values.workdir ?? values.cwd) : null,
        sessionId,
        input,
      });
    },
  });
  return invocations.length > 0
    ? invocations
    : [{ tool: "exec_command", command: null, cwd: null, sessionId: null, input: null, unresolvedSource: source }];
}
