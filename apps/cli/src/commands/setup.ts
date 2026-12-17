import { baseDir, nextSetup, validateSetupAnswer, type NextSetup, type SetupKey } from "@mvpb/core";
import { applySetup, answersFrom, gatherFacts, SETUP_KEYS } from "../setup.js";
import { print, type CommandEnv } from "./env.js";

export function registerSetupCommands({ program, ctx, svc, eng }: CommandEnv): void {
  const setup = program.command("setup").description("Setup questions: platform, account, repos, layout, frontend, backend, database, ORM, UI library, styling, state, auth");

  async function setupContext() {
    const engine = eng();
    const state = engine.state;
    if (state.step !== "setup") {
      throw new Error(`Setup runs after the plan is approved. Current step: ${state.step}.`);
    }
    if (typeof state.setup["openspecDir"] === "string") {
      throw new Error("Setup is already applied. Run /mvpb:continue.");
    }
    const s = svc();
    const { facts, provider } = await gatherFacts(ctx.root, baseDir(state), s.store, s.providerFor);
    return { engine, facts, provider, s, answers: answersFrom(state.setup) };
  }

  const describe = (n: NextSetup): string => {
    if (n.kind === "ready") return "All questions answered. Run: mvpb setup apply";
    if (n.kind === "blocked") return `${n.reason} ${n.action}`;
    const q = n.question;
    const opts = (q.options ?? [])
      .map((o) => `  - ${o.value}: ${o.label}${o.disabledReason ? ` [not available: ${o.disabledReason}]` : ""}${o.value === q.default ? " (default)" : ""}`)
      .join("\n");
    return `${q.key}: ${q.prompt}\n${opts || `  default: ${q.default}`}`;
  };

  setup
    .command("next")
    .description("Show the next question with its options and default")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const { facts, answers } = await setupContext();
      const n = nextSetup(answers, facts);
      print(ctx, !!o.json, n, describe(n));
    });

  setup
    .command("answer <key> <value>")
    .description("Record an answer (validated against what is actually possible)")
    .action(async (key: string, value: string) => {
      if (!(SETUP_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown question ${key}`);
      const { engine, facts, answers } = await setupContext();
      const err = validateSetupAnswer(key as SetupKey, value, answers, facts);
      if (err) {
        ctx.out(`Cannot use that answer: ${err}`);
        process.exitCode = 1;
        return;
      }
      engine.updateSetup({ [key]: value });
      ctx.out(`${key} = ${value}`);
    });

  setup
    .command("defaults")
    .description("Accept the default for every remaining question")
    .action(async () => {
      const { engine, facts, answers } = await setupContext();
      for (;;) {
        const n = nextSetup(answers, facts);
        if (n.kind !== "question") {
          ctx.out(describe(n));
          if (n.kind === "blocked") process.exitCode = 1;
          return;
        }
        const q = n.question;
        const err = validateSetupAnswer(q.key, q.default, answers, facts);
        if (err) throw new Error(`Default for ${q.key} is not usable: ${err}`);
        answers[q.key] = q.default;
        engine.updateSetup({ [q.key]: q.default });
        ctx.out(`${q.key} = ${q.default}`);
      }
    });

  setup
    .command("reset")
    .description("Clear the setup answers (before apply)")
    .action(async () => {
      const { engine } = await setupContext();
      engine.updateSetup(Object.fromEntries([...SETUP_KEYS, "stack"].map((k) => [k, undefined])));
      ctx.out("Setup answers cleared.");
    });

  setup
    .command("apply")
    .description("Create or verify the repos, clone them into subfolders, create the board")
    .action(async () => {
      const { engine, facts, provider, s, answers } = await setupContext();
      const n = nextSetup(answers, facts);
      if (n.kind !== "ready" || !provider) {
        ctx.out(describe(n));
        process.exitCode = 1;
        return;
      }
      const r = await applySetup({ root: ctx.root, engine, provider, store: s.store, ...(facts.detected ? { detected: facts.detected } : {}), ...(facts.detectedExtras ? { detectedExtras: facts.detectedExtras } : {}), ...(facts.detectedProd ? { detectedProd: facts.detectedProd } : {}), ...(s.git ? { git: s.git } : {}) });
      const done = await engine.done("setup");
      const unprotected = Object.entries(r.protection)
        .filter(([, pr]) => !pr.protected)
        .map(([role, pr]) => `WARNING: main in ${r.repos[role as keyof typeof r.repos]?.name ?? role} is NOT protected (${pr.reason ?? "unknown reason"}). Agents work through PRs by convention only until this is fixed.`);
      const lines = [
        ...Object.entries(r.repos).map(([role, x]) => `${role}: ${x.url} -> ./${x.dir}`),
        ...unprotected,
        ...r.warnings.map((x) => `WARNING: ${x}. Check this choice; the agent will be told.`),
        ...(r.board ? [`board: ${r.board.url}`] : []),
        ...(r.imported ? [`existing code: ${r.imported} files imported into the repos`] : []),
        `openspec: ./${r.openspecDir}`,
        done.ok ? `Setup complete. Next: ${done.next}. Run /mvpb:continue.` : `Setup not complete: ${done.reason}`,
      ];
      ctx.out(lines.join("\n"));
      if (!done.ok) process.exitCode = 1;
    });
}
