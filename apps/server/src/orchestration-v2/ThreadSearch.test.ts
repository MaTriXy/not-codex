import { assert, it } from "@effect/vitest";
import { ProjectId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { searchThreadMessages } from "./ThreadSearch.ts";
import { buildSearchSnippet } from "./SearchSnippet.ts";
import { plainSearchText } from "./messageSearchIndex.ts";

it.layer(NodeSqliteClient.layerMemory())("Thread search", (it) => {
  it.effect("upgrades readable messages and keeps the index in sync across edits and removal", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 85 });
      const model = '{"instanceId":"codex","model":"one"}';
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,default_model_selection_json,scripts_json,created_at,updated_at)
        VALUES ('p','P','/p',${model},'[]','now','now')`;
      for (const thread of ["t", "second", "task-child"]) {
        yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,created_at,updated_at)
        VALUES (${thread},'p','Title',${model},'now','now')`;
      }
      const add = (id: string, text: string, thread = "t", role = "user", streaming = 0) =>
        sql`INSERT INTO projection_thread_messages(message_id,thread_id,text,role,is_streaming,created_at,updated_at)
        VALUES(${id},${thread},${text},${role},${streaming},'2026-12-24T00:00:00.000Z','2026-12-24T00:00:00.000Z')`;
      yield* add("cjk", "历史部署流程");
      yield* add("a", "Fix [\\_\\_init\\_\\_.py](https://example.org/secret-url) in **Café**.");
      yield* add("b", "<em>Release</em> foo\\_bar <sup>2</sup>", "t", "assistant");
      yield* add("c", "Release", "task-child");
      yield* add("d", "Release", "t", "system");
      yield* runMigrations();
      const find = (query: string) =>
        searchThreadMessages(sql, { query }).pipe(Effect.map((value) => value.matches));
      assert.equal((yield* find("__init__.py"))[0]?.snippet, "Fix __init__.py in Café.");
      assert.equal((yield* find("cafe"))[0]?.messageId, "a");
      assert.isEmpty(yield* find("secret-url"));
      assert.equal((yield* find("foo_bar"))[0]?.snippet, "Release foo_bar ²");
      assert.equal((yield* find("Release"))[0]?.hits, 1);
      assert.isEmpty(
        (yield* searchThreadMessages(sql, { query: "Release", projectId: ProjectId.make("other") }))
          .matches,
      );
      yield* add("e", "Release notes", "second", "assistant", 1);
      assert.lengthOf(yield* find("Release"), 1);
      yield* sql`UPDATE projection_thread_messages SET is_streaming=0 WHERE message_id='e'`;
      assert.lengthOf(yield* find("Release"), 2);
      assert.equal((yield* find('"release notes"'))[0]?.threadId, "second");
      yield* sql`UPDATE projection_threads SET archived_at='now' WHERE thread_id='second'`;
      assert.lengthOf(yield* find("Release"), 1);
      yield* sql`UPDATE projection_threads SET archived_at=NULL WHERE thread_id='second'`;
      yield* sql`UPDATE projection_thread_messages SET text='updated message' WHERE message_id='e'`;
      assert.lengthOf(yield* find("Release"), 1);
      assert.equal((yield* find("部署"))[0]?.threadId, "t");
      yield* sql`INSERT INTO projection_thread_messages(message_id,thread_id,text,role,is_streaming,created_at,updated_at)
        WITH RECURSIVE history(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM history WHERE i<20005)
        SELECT 'later-'||i,'second','A newer message','assistant',0,'2026-12-25T00:00:00.000Z','2026-12-25T00:00:00.000Z' FROM history`;
      assert.equal((yield* find("部署"))[0]?.threadId, "t");
      assert.equal((yield* find("foo_bar"))[0]?.messageId, "b");
      yield* sql`DELETE FROM projection_thread_messages WHERE message_id='b'`;
      assert.isEmpty(yield* find("Release"));
      yield* sql`UPDATE projection_projects SET deleted_at='now' WHERE project_id='p'`;
      assert.isEmpty(yield* find("cafe"));
      yield* sql`UPDATE projection_projects SET deleted_at=NULL WHERE project_id='p'`;
      yield* sql`DROP TABLE orchestration_v2_message_search`;
      assert.equal((yield* find("newer message"))[0]?.threadId, "second");
      assert.isEmpty(yield* find("部署"));
    }),
  );
});

it("keeps literal code and paths while decoding Markdown in prose", () => {
  assert.equal(plainSearchText("foo\\_bar `foo\\_bar`"), "foo_bar `foo\\_bar`");
  assert.equal(
    plainSearchText(
      'Inspect [\\_\\_nested\\_\\_.py](https://example.test/Foo_(bar_(baz))) and [quoted-plan](https://example.test/path "say \\"v2\\"") now',
    ),
    "Inspect __nested__.py and quoted-plan now",
  );
  assert.equal(
    plainSearchText(
      "See [guide](<docs/some guide.md> (details)) and [\\[test\\]](https://example.org/a[b]).",
    ),
    "See guide and [test].",
  );
  assert.equal(plainSearchText("C:\\_build\\output"), "C:\\_build\\output");
  assert.equal(buildSearchSnippet("A <b>match</b> in `<b>code</b>`", 0), "A match in <b>code</b>");
});
it.effect("starts snippets a few words before the match so one line shows it", () =>
  Effect.sync(() => {
    const snippet = (text: string, word: string) => buildSearchSnippet(text, text.indexOf(word));
    const long = `${"lead ".repeat(60)}the NEEDLE sits here ${"tail ".repeat(60)}`;
    const cut = snippet(long, "NEEDLE");
    assert.isAtMost(cut.length, 240);
    assert.match(cut, /^…(lead ){2,4}the NEEDLE sits here/);
    assert.isTrue(cut.endsWith("…"));
    // Whitespace collapses only in the shown part, so the offset still lands.
    assert.match(snippet(`${"word\n\n  ".repeat(60)}un café`, "café"), /un café$/);
    // A cut never splits an emoji's surrogate pair.
    assert.notMatch(
      snippet(`x${"🚀".repeat(200)}needle`, "needle"),
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/,
    );
    assert.equal(snippet(`needle${" ".repeat(473)}🚀 tail`, "needle"), "needle 🚀…");
    assert.equal(snippet(`match${" ".repeat(474)}🇺🇸 🇫🇷 rest`, "match"), "match 🇺🇸…");
    assert.equal(snippet(`match${" ".repeat(470)}👨‍👩‍👧 rest`, "match"), "match 👨‍👩‍👧…");
    assert.equal(snippet(`needle${" ".repeat(473)}\r\n`, "needle"), "needle");
    // Nor before a mark or skin tone that would lose the character it belongs to.
    const thai = "ภาษาไทยเขียนต่อกันไม่เว้นวรรคระหว่างคำนะค้นหาคำนี้";
    assert.equal(snippet(thai, "ค้นหา"), "…นไม่เว้นวรรคระหว่างคำนะค้นหาคำนี้");
    assert.equal(snippet(`${"👍🏽".repeat(10)}OKneedle`, "needle"), `…${"👍🏽".repeat(5)}OKneedle`);
    assert.equal(snippet(`x${"👩‍💻".repeat(6)}--needle`, "needle"), `…${"👩‍💻".repeat(4)}--needle`);
    assert.equal(snippet(`start${"🇨🇦".repeat(8)}--needle`, "needle"), `…${"🇨🇦".repeat(5)}--needle`);
    assert.match(snippet(`${"\u0600".repeat(300)}needle`, "needle"), /needle/);
    // Nor after half a flag or a joined emoji, which would draw as a different character.
    const flagCut = snippet(`needle${"a".repeat(230)}🇧🇩 tail`, "needle");
    assert.equal(flagCut, `needle${"a".repeat(230)}…`);
    const familyCut = snippet(`needle${"a".repeat(228)}👨\u200d👩\u200d👧 tail`, "needle");
    assert.equal(familyCut, `needle${"a".repeat(228)}…`);
    // Emphasis and code marks go, as the thread shows the text.
    assert.equal(buildSearchSnippet("Use **bold** and `code` here", 0), "Use bold and code here");
    assert.equal(buildSearchSnippet("Call __init__ first", 0), "Call __init__ first");
    // Stars that are not a bold pair stay: in code, around spaces, or alone in a glob.
    assert.equal(
      buildSearchSnippet("Lint `src/**/*.ts` and **/*.tsx files", 0),
      "Lint src/**/*.ts and **/*.tsx files",
    );
    assert.equal(
      buildSearchSnippet("Is `2**10` or 2 ** 10 slow, **really**?", 0),
      "Is 2**10 or 2 ** 10 slow, really?",
    );
    assert.equal(
      buildSearchSnippet("```py\nf(**kwargs)\n```\n\n**/a and **b**", 0),
      "py f(**kwargs) **/a and b",
    );
    // An unpaired backtick is literal text; an unclosed fence opening a line still goes.
    assert.equal(
      buildSearchSnippet("Press ` then ``` to open the console", 0),
      "Press ` then ``` to open the console",
    );
    assert.equal(buildSearchSnippet("Run:\n   ```sh\nls -la", 0), "Run: sh ls -la");
    // A bold span reaching past either end of the excerpt still loses its marks.
    const longBold = `**needle ${"important text ".repeat(40)}end**`;
    assert.match(snippet(longBold, "needle"), /^needle important text /);
    assert.equal(
      snippet(`Remember: **always run the formatter before the needle change** ok`, "needle"),
      "…formatter before the needle change ok",
    );
    assert.equal(
      snippet(`\`f(**a, ${"x".repeat(40)} needle **b)\` ok`, "needle"),
      "…needle **b) ok",
    );
    // Short text still moves a late match into view.
    assert.equal(snippet(`${"word ".repeat(20)}needle`, "needle"), "…word word word word needle");
  }),
);
