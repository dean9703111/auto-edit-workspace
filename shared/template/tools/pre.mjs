#!/usr/bin/env node
// 還沒錄音就先做旁白的動畫（122）。說明見 --help、.agents/skills/auto-edit-longform/references/pre-design.md
import path from 'node:path';
import { splitFlag, valueOf, isMain } from './lib/cli.mjs';
import { pathsFrom, projectLabel } from './lib/project.mjs';
import { loadScenes } from './lib/scenes.mjs';
import { fail } from './lib/say.mjs';
import { makeCmd, fillCmd, checkCmd, applyCmd, PRE_DIR } from './lib/pre.mjs';

const HELP = `還沒錄音，先把旁白的動畫做好；錄完、剪乾淨之後照字套進正式專案（零依賴，只用 Node 22 與 ffmpeg；暫時的旁白用 macOS 內建語音，沒有就用估計的語速）

node shared/template/tools/pre.mjs make  --project projects/<專案> [--voice Meijia｜none]
    照 講稿.md 建一個小專案 projects/<專案>/${PRE_DIR}/：暫時的旁白、字幕、章節卡、講者與錄影的佔位圖，寫 ${PRE_DIR}/work/分段.md（★＝要做動畫的旁白）。
    專案有 口播分段.json（[{ text, who: "講者"｜"旁白", shot: "錄影檔名" }]）就照它分；沒有就全部當旁白。
    講稿改過就再跑一次：做好的動畫留著、時間照字重排，列出哪幾段的字變了。
node shared/template/tools/pre.mjs fill  --project projects/<專案>
    把 ${PRE_DIR}/work/drafts/*.json 的分鏡（[{ id, from, to, story: { say, idea, why } }]）收進 ${PRE_DIR} 的 plan.json，印派工。之後的 build、audit、預覽都用 --project projects/<專案>/${PRE_DIR}
node shared/template/tools/pre.mjs check --project projects/<專案>
    做好幾段、講稿在那之後改了哪幾句
node shared/template/tools/pre.mjs apply --project projects/<專案> [--dry-run]
    正式的 work/rough.srt 好了之後：動畫、鏡位腳本、章節卡、素材帶進正式專案，句號照字換；列出字變了的段和還要排的講者、錄影
`;

async function main(argv) {
  const cmd = argv[0], flags = {};
  if (!cmd || cmd === '--help' || argv.includes('--help')) { console.log(HELP); return 0; }
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`看不懂「${argv[i]}」→ pre.mjs --help`);
    const [k, inline] = splitFlag(argv[i]);
    if (k === 'dry-run') flags.dryRun = true;
    else if (['project', 'voice', 'template'].includes(k)) [flags[k], i] = valueOf(argv, i, k, inline);
    else throw new Error(`沒有 --${k} → pre.mjs --help`);
  }
  const run = { make: makeCmd, fill: fillCmd, check: checkCmd, apply: applyCmd }[cmd];
  if (!run) throw new Error(`沒有「${cmd}」這個指令 → pre.mjs --help`);
  const P = pathsFrom(flags);
  if (path.basename(P.project) === PRE_DIR) throw new Error(`--project 寫正式專案（不是 ${PRE_DIR}/）`);
  return run(P.project, { label: projectLabel(P, P.project), templateDir: P.templateDir, scenesList: () => loadScenes(P.templateDir), voice: flags.voice, dryRun: flags.dryRun });
}

if (isMain(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }).catch((e) => { console.log(String(e.message).startsWith('✖') ? e.message : fail(e.message)); process.exitCode = 1; });
