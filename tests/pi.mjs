import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';

const root = execFileSync('npm', ['root','-g'], {encoding:'utf8'}).trim();
const {loadExtensions} = await import(resolve(root, '@earendil-works/pi-coding-agent/dist/core/extensions/loader.js'));
const result = await loadExtensions([resolve('pi/firefox.ts')], process.cwd());
assert.equal(result.errors.length, 0);
const ext = result.extensions[0];
const tool = ext.tools.get('firefox').definition;
const call = async (action, options={}) =>
  (await tool.execute('test', {action,...options})).content.at(-1).text;
try {
  assert.match(await call('status'), /Extension/);
  await call('new_tab', {url:process.argv[2]});
  const status = await call('status');
  console.log(status.split('\n')[0]);
  const max_width = Number(status.match(/Viewport (\d+)×/)[1]);
  await call('screenshot', {max_width});
  assert.match(await call('click_at',{x:40,y:40}), /click:40/);
  await call('screenshot', {max_width});
  assert.match(await call('drag',{x:60,y:240,to_x:400,to_y:240}), /card moved/);
  console.log('PASS Pi');
} finally {
  for (const fn of ext.handlers.get('session_shutdown')) await fn({});
}
