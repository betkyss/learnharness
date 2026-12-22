import { Lexer, type Token, type Tokens } from "marked";
import { decodeHTMLStrict } from "entities";

export type LessonRow = { id: string; parts: { text: string; markdown: boolean }[] };

// Parse structure, not HTML. No evaluation, image requests, rendered controls,
// markdown delimiters, link destinations or accidental cross-cell matches.
export function lessonText(parts: LessonRow["parts"]): string[] | null {
	const runs: string[] = [];
	let line = "";
	let unsupported = false;
	const flush = () => {
		const text = line.replace(/[\t\r\n\f ]+/g, " ").trim();
		if (text) runs.push(text);
		line = "";
	};
	const visit = (tokens: Token[]) => {
		for (const token of tokens) {
			switch (token.type) {
				case "text":
					if (token.tokens) visit(token.tokens);
					else line += decodeHTMLStrict(token.text);
					break;
				case "escape": case "codespan": line += token.text; break;
				case "strong": case "em": case "del": case "link": visit(token.tokens!); break;
				case "paragraph": case "heading": case "blockquote": case "list_item":
					flush(); visit(token.tokens!); flush(); break;
				case "list": flush(); visit((token as Tokens.List).items); break;
				case "code":
					flush();
					if (/^(mermaid|svg)\b/i.test(token.lang ?? "")) unsupported = true;
					else runs.push(token.text);
					break;
				case "table": {
					flush();
					const table = token as Tokens.Table;
					for (const row of [table.header, ...table.rows]) for (const cell of row) { visit(cell.tokens); flush(); }
					break;
				}
				case "br": case "hr": case "space": case "def": flush(); break;
				default: unsupported = true;
			}
		}
	};
	for (const part of parts) {
		if (!part.markdown) { if (part.text) runs.push(part.text); continue; }
		// Use the actual DOM for math and embedded content rather than
		// returning hits in raw TeX, metadata or unrendered HTML.
		if (/\$[^$]+\$|\\[([]/.test(part.text)) return null;
		visit(Lexer.lex(part.text, { gfm: true, breaks: true }));
		if (unsupported) return null;
		flush();
	}
	return runs;
}
