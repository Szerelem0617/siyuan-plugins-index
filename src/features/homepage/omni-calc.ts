/**
 * omni-calc.ts
 * 轻量纯前端算式求值器（无 eval / Function），专用于全能搜索框即时计算。
 */

const OPERATOR_RE = /[+\-*/^%]/;
const VALID_CHARS_RE = /^[0-9+\-*/^%.() \t]+$/;
const DATE_LIKE_RE = /^\d{4}-\d{1,2}(?:-\d{1,2})?$/;

type Token =
    | { type: "num"; value: number }
    | { type: "op"; value: string }
    | { type: "lparen" }
    | { type: "rparen" };

function normalizeExpr(raw: string): string {
    return raw
        .trim()
        .replace(/[×✕]/g, "*")
        .replace(/÷/g, "/")
        .replace(/[（]/g, "(")
        .replace(/[）]/g, ")")
        .replace(/−/g, "-")
        .replace(/\*\*/g, "^");
}

function tokenize(expr: string): Token[] | null {
    const tokens: Token[] = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (ch === " " || ch === "\t") {
            i++;
            continue;
        }
        if ((ch >= "0" && ch <= "9") || ch === ".") {
            let numStr = "";
            let dotCount = 0;
            while (i < expr.length && ((expr[i] >= "0" && expr[i] <= "9") || expr[i] === ".")) {
                if (expr[i] === ".") dotCount++;
                if (dotCount > 1) return null;
                numStr += expr[i++];
            }
            if (numStr === ".") return null;
            const value = Number(numStr);
            if (!Number.isFinite(value)) return null;
            tokens.push({ type: "num", value });
            continue;
        }
        if (ch === "(") {
            tokens.push({ type: "lparen" });
            i++;
            continue;
        }
        if (ch === ")") {
            tokens.push({ type: "rparen" });
            i++;
            continue;
        }
        if ("+-*/^%".includes(ch)) {
            tokens.push({ type: "op", value: ch });
            i++;
            continue;
        }
        return null;
    }
    return tokens;
}

class ExprParser {
    private pos = 0;
    constructor(private readonly tokens: Token[]) {}

    private peek(): Token | undefined {
        return this.tokens[this.pos];
    }

    private consume(): Token | undefined {
        return this.tokens[this.pos++];
    }

    public parse(): number | null {
        const val = this.parseAddSub();
        if (val === null || this.pos !== this.tokens.length) return null;
        return Number.isFinite(val) ? val : null;
    }

    private parseAddSub(): number | null {
        let left = this.parseMulDiv();
        if (left === null) return null;
        while (true) {
            const tok = this.peek();
            if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
                this.consume();
                const right = this.parseMulDiv();
                if (right === null) return null;
                left = tok.value === "+" ? left + right : left - right;
            } else {
                break;
            }
        }
        return left;
    }

    private parseMulDiv(): number | null {
        let left = this.parsePower();
        if (left === null) return null;
        while (true) {
            const tok = this.peek();
            if (tok?.type === "op" && (tok.value === "*" || tok.value === "/")) {
                this.consume();
                const right = this.parsePower();
                if (right === null) return null;
                if (tok.value === "/" && right === 0) return null;
                left = tok.value === "*" ? left * right : left / right;
            } else {
                break;
            }
        }
        return left;
    }

    private parsePower(): number | null {
        const base = this.parseUnary();
        if (base === null) return null;
        const tok = this.peek();
        if (tok?.type === "op" && tok.value === "^") {
            this.consume();
            const exp = this.parsePower();
            if (exp === null) return null;
            return Math.pow(base, exp);
        }
        return base;
    }

    private parseUnary(): number | null {
        const tok = this.peek();
        if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
            this.consume();
            const val = this.parseUnary();
            if (val === null) return null;
            return tok.value === "-" ? -val : val;
        }
        return this.parsePostfix();
    }

    private parsePostfix(): number | null {
        let val = this.parsePrimary();
        if (val === null) return null;
        while (true) {
            const tok = this.peek();
            if (tok?.type === "op" && tok.value === "%") {
                this.consume();
                val = val / 100;
            } else {
                break;
            }
        }
        return val;
    }

    private parsePrimary(): number | null {
        const tok = this.peek();
        if (!tok) return null;
        if (tok.type === "num") {
            this.consume();
            return tok.value;
        }
        if (tok.type === "lparen") {
            this.consume();
            const val = this.parseAddSub();
            if (val === null || this.peek()?.type !== "rparen") return null;
            this.consume();
            return val;
        }
        return null;
    }
}

export function evaluateQuickMath(raw: string): { expression: string; result: string } | null {
    const expr = normalizeExpr(raw);
    if (!expr || !OPERATOR_RE.test(expr) || !VALID_CHARS_RE.test(expr)) return null;

    const compact = expr.replace(/\s+/g, "");
    if (DATE_LIKE_RE.test(compact)) return null;
    // 排除仅带前导正负号的单数字（如 "-12"）
    if (/^[+-]?\d+(?:\.\d+)?$/.test(compact)) return null;

    const tokens = tokenize(expr);
    if (!tokens || tokens.length < 2) return null;

    const value = new ExprParser(tokens).parse();
    if (value === null || !Number.isFinite(value)) return null;

    const cleaned = Object.is(value, -0) ? 0 : Number(value.toPrecision(12));
    return { expression: expr, result: String(cleaned) };
}
