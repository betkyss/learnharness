// Standalone synthetic benchmark data only. Never write into a real profile.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const base = path.resolve('node_modules/.perf/data/chats');
mkdirSync(base, { recursive: true });
const date = new Date().toISOString();
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const tree = {
	version: 1,
	nodes: Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, title: `Этап ${i + 1}: работа команды` })),
	edges: Array.from({ length: 14 }, (_, i) => ({ from: `n${Math.floor(i / 2)}`, to: `n${i + 1}` })).concat([3,5,7].map(i => ({ from: `n${i}`, to: `n${i + 3}` }))),
};
const text = text => ({ type: 'text', text });
const options = ['Ожидать', 'Начать', 'Отменить'].map((label, i) => ({ label, value: `v${i}` }));
const paragraph = 'Рассмотрим, как команда выполняет отдельный шаг. Поручение поступает в очередь. Исполнитель проверяет условия и принимает решение. Если состояние изменилось, нужно проверить его повторно. ';
const example = '\n\n```js\nconst pending = tasks.filter(task => task.active)\nfor (const task of pending) run(task)\n```\n\n';
for (const [id, n] of [['short', 4], ['mid', 34], ['long', 139]]) {
	const messages = [];
	function add(role, content, extra = {}) {
		messages.push({ role, content, id: `m${messages.length}`, timestamp: Date.now() - 1e7 + messages.length * 500, ...extra });
	}
	const assistant = (content, stopReason = 'stop') => add('assistant', content, { api: 'openai-completions', provider: 'custom', model: 'test', usage, stopReason });
	const call = (name, id, args) => ({ type: 'toolCall', id, name, arguments: args });
	const result = (toolName, toolCallId, details, body = 'ok') => add('toolResult', [text(body)], { toolCallId, toolName, details, isError: false });
	add('user', 'Объясни работу очереди');
	assistant([call('plan_init', 'init', {tree})], 'toolUse');
	result('plan_init', 'init', {ok: true, tree});
	for (let i = 1; i <= n; i++) {
		for (let j = 0; j < (i % 15 === 0 ? 1 : 2); j++) add('custom', 'Справочный материал', {customType: 'side-question', display: false, details: {}});
		if (i % 9 !== 0) {
			const t = i % 2 ? 'read' : 'grep';
			assistant([call(t, 't' + i, {path: 'task.ts', pattern: 'queue'})], 'toolUse');
			result(t, 't' + i, {}, 'function task() {}\n'.repeat(1450));
		}
		const q = {question: `Что сделать на этапе ${i}?`, type: 'check', options, correctAnswer: 'v1', explanation: 'Условие выполнено.', nodeId: `n${(i - 1) % 15}`};
		const txt = `### Шаг ${i}\n\n${i === 1 ? 'МаякНачала. ' : ''}${paragraph.repeat(4)}${example}${paragraph.repeat(3)}\n\n|Роль|Ожидание|Задача|\n|---|---|---|\n|Лидер|0|Назначение|\n|Участник|1|Проверка|\n\n${i % 5 ? example : ''}${paragraph}`;
		if (i % 4 && i < n) {
			assistant([text(txt), call('quiz', 'q' + i, q)], 'toolUse');
			result('quiz', 'q' + i, {kind:'quiz', tool:'quiz', questionType:'check', questionText:q.question, options:options.map((x,j)=>({index:j+1,label:x.label})), answers:[{...options[1],index:2}], correct:true, correctIndices:[2], explanation:q.explanation, answeredAt:date, dontKnow:false, confidence:75});
		} else {
			assistant([text(txt)]);
			if (i < n) add('user', 'А как это работает?');
		}
	}
	const data = JSON.stringify({id: 'chat_' + id, tree, title: 'Тест ' + id, messages, createdAt: date, updatedAt: date});
	writeFileSync(path.join(base, 'chat_' + id + '.json'), data, {flag: 'wx'});
	console.log(id, messages.length, Buffer.byteLength(data));
}
