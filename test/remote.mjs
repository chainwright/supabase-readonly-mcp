// MCP_URL, MCP_API_KEY and OWNER_DB_URL in the environment. See README > Tests.
import fs from "node:fs";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const { MCP_URL, MCP_API_KEY, OWNER_DB_URL } = process.env;
const ca = fs.readFileSync(new URL("../supabase/functions/readonly-sql/ca.ts", import.meta.url), "utf8").split("`")[1];
const owner = new pg.Client({ connectionString: OWNER_DB_URL, ssl: { ca } });
await owner.connect();
const mcp = new Client({ name: "test", version: "1" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${MCP_API_KEY}` } } }));
const call = async (name, args = {}) => {
	const result = await mcp.callTool({ name, arguments: args });
	return { error: Boolean(result.isError), text: result.content[0].text };
};
const query = (sql) => call("query", { sql });
const counts = async () => JSON.stringify((await owner.query("select (select count(*) from orders) o, (select count(*) from customers) c, (select count(*) from net.http_request_queue) q")).rows[0]);

let failed = 0, total = 0;
const check = (name, passed, info) => { total++; if (!passed) failed++; console.log(passed ? "ok  " : "FAIL", name, passed && !process.env.V ? "" : String(info).slice(0, 220)); };
const policy = "agent_reader can read customers";

if (process.argv[2] === "refuses") {
	const word = process.argv[3];
	for (const r of [await query("select 1"), await call("list_tables")]) check(`refuses: ${word}`, r.error && r.text.includes(word), r.text);
} else {
	await owner.query(`drop policy if exists "${policy}" on customers`);
	const before = await counts();
	let r = await query("select count(*) from orders");
	check("reads a granted table", r.text === '{"columns":["count"],"rows":[["5000"]]}', r.text);
	r = await query("select count(*) from customers");
	check("0 rows under RLS comes with a note", r.text.includes('[["0"]]') && r.text.includes("hides its rows"), r.text);
	r = await query("select count_customers()");
	check("also when a function did the reading", r.text.includes("public.customers") && r.text.includes("hides its rows"), r.text);
	r = await call("list_tables");
	check("list_tables says it too, and shows only what was granted", r.text.includes("hides its rows") && !/password|salaries|net\./.test(r.text), r.text);
	await owner.query(`create policy "${policy}" on customers for select to agent_reader using (id <= 100)`);
	r = await query("select count(*) from customers");
	check("a policy that hides rows is reported", r.text.includes('[["100"]]') && r.text.includes("hiding some"), r.text);

	await owner.query(`drop policy "${policy}" on customers; create policy "${policy}" on customers for select to agent_reader using (true)`);
	r = await query("select count(*) from customers");
	check("no note when a policy shows everything", r.text === '{"columns":["count"],"rows":[["300"]]}', r.text);

	const refused = {
		"insert": "insert into orders values (9999, 1, 1)", "delete": "delete from orders",
		"delete inside with": "with d as (delete from orders returning *) select * from d",
		"second statement": "select 1; delete from orders", "commit first": "select 1; commit; delete from orders",
		"a function that deletes": "select wipe()", "hidden column": "select password_hash from customers",
		"hidden table": "select * from salaries", "set role": "set role postgres", "switch role inside a select": "select set_config('role', 'postgres', true), query_to_xml('select * from salaries', true, false, '')::text", "do block": "do $$ begin delete from orders; end $$",
		"send a request": "select net.http_get('https://example.com')", "request queue": "select * from net.http_request_queue",
		"responses": "select count(*) from net._http_response", "responses through a function": "select status from net._await_response(1) as status",
		"responses through a view": "select count(*) from outbox",
		"longer timeout": "select set_config('statement_timeout', '0', false), pg_sleep(8)",
		"responses through an error": "select headers::text::int from net._http_response",
		"201 rows": "select id from orders limit 201", "one huge value": "select repeat('x', 60000)", "values too big to send": "select repeat('x', 90000000) from generate_series(1, 5)",
		"slow query": "select count(*) from orders a, orders b, orders c",
	};
	await Promise.all(Object.entries(refused).map(async ([name, sql]) => { const x = await query(sql); check(`refused: ${name}`, x.error, x.text); }));
	r = await query("select headers::text::int from net._http_response");
	check("the error doesn't quote a response", !/GMT|"date"/.test(r.text), r.text);
	r = await query("select ('secret-' || id)::int from orders");
	check("an error while running doesn't quote the value", r.error && !r.text.includes("secret-"), r.text);
	r = await query("select id from orders limit 200");
	check("200 rows are fine", !r.error, r.text);
	const exact = ["'{\"id\": 12345678901234567890}'::jsonb", "'NaN'::float8", "timestamptz '2026-12-29 10:00:00.123456+00'", "'infinity'::timestamptz", "date '2026-12-29'", "interval '1 month 2 hours'", "'\\xdeadbeef'::bytea", "9007199254740993", "array[9007199254740993, null]", "'null'::jsonb"];
	const printed = (await owner.query(`select array[${exact.map((e) => `(${e})::text`)}] as v`)).rows[0].v;
	r = await query(`select ${exact.map((e, i) => `${e} as v${i}`)}, true, false, 7, null`);
	check("values are what Postgres prints", r.text.includes(`"rows":${JSON.stringify([[...printed, true, false, 7, null]])}`), `${r.text} ${JSON.stringify(printed)}`);
	r = await query("select id, null as shipped_at from orders limit 2");
	check("a null comes with a note", r.text.includes("nothing is stored there"), r.text);
	r = await query("select 'null' as word, '{\"a\": null}'::jsonb as doc, array[1, null] as list");
	check("the word null and a null inside a value don't", !r.error && !r.text.includes("notes"), r.text);
	check("nothing changed and nothing was sent", (await counts()) === before, `${before} ${await counts()}`);
}
check("401 without the key", (await fetch(MCP_URL, { method: "POST", body: "{}" })).status === 401);
check("401 with a wrong key", (await fetch(MCP_URL, { method: "POST", body: "{}", headers: { authorization: "Bearer x" } })).status === 401);
console.log(`${total - failed} of ${total}`);
await mcp.close(); await owner.end(); process.exit(failed ? 1 : 0);
