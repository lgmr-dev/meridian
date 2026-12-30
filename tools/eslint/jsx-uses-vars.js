function rootJsxIdentifier(node) {
  if (!node) return null;
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "JSXMemberExpression") return rootJsxIdentifier(node.object);
  if (node.type === "JSXNamespacedName") return rootJsxIdentifier(node.namespace);
  return null;
}

function isIntrinsicElementName(node, name) {
  return node.type === "JSXIdentifier" && /^[a-z]/.test(name);
}

function markVariableAsUsed(context, name, node) {
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  if (typeof sourceCode.markVariableAsUsed === "function") {
    return sourceCode.markVariableAsUsed(name, node);
  }
  if (typeof context.markVariableAsUsed === "function") {
    return context.markVariableAsUsed(name);
  }
  return false;
}

const jsxUsesVarsRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Mark JSX component identifiers as variable usage so no-unused-vars does not report rendered components.",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = rootJsxIdentifier(node.name);
        if (!name || isIntrinsicElementName(node.name, name)) return;
        markVariableAsUsed(context, name, node);
      },
    };
  },
};

export default {
  meta: {
    name: "meridian-eslint",
  },
  rules: {
    "jsx-uses-vars": jsxUsesVarsRule,
  },
};
