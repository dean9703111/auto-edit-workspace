// 121 字幕用字：引號成對、用字表（shared/setting.json 的 wording）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { imp } from './helpers.mjs';

const { captionTextFindings, saveWording } = await imp('lib/caption-text.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-wording-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const cues = (...t) => t.map((text, i) => ({ n: i + 1, text }));

test('121 引號：一段話跨好幾句、有開有收不報；少開頭、少收尾各報一次', () => {
  assert.deepEqual(captionTextFindings(cues('「找到信後', '幫我婉拒」', '按「專案」')), []);
  assert.match(captionTextFindings(cues('你要不要出書', '一起火一波？」')).join(), /#2「一起火一波？」」多一個 」/);
  const f = captionTextFindings(cues('「我很熟悉', '不要客氣', '「下個月！」'));
  assert.equal(f.length, 1);
  assert.match(f[0], /#1「「我很熟悉」的 「 沒有收尾/);
});

test('121 用字表：出現不要的寫法就報是哪幾句；沒設定就不管', () => {
  const c = cues('填寫 AI 的身份', '用你的身分去讀取', '除了指定身份外');
  assert.deepEqual(captionTextFindings(c), []);
  assert.match(captionTextFindings(c, { 身份: '身分' }).join(), /「身份」要寫成「身分」：#1、#3 /);
});

test('121 status.mjs --wording：加一條、拿掉一條、其他設定留著；寫錯格式會說怎麼寫', () => {
  fs.writeFileSync(path.join(dir, 'setting.json'), JSON.stringify({ agents: 6 }));
  assert.deepEqual(saveWording(dir, '身份=身分'), { 身份: '身分' });
  assert.deepEqual(saveWording(dir, '會議記錄 = 會議紀錄'), { 身份: '身分', 會議記錄: '會議紀錄' });
  saveWording(dir, '身份=');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'setting.json'), 'utf8')), { agents: 6, wording: { 會議記錄: '會議紀錄' } });
  assert.throws(() => saveWording(dir, '身份'), /不要的寫法=要的寫法/);
});
