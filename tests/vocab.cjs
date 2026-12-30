const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = vm.createContext({});
for (const file of ['privacy', 'texts']) {
  vm.runInContext(fs.readFileSync(__dirname + '/../js/' + file + '.js', 'utf8'), ctx);
}
const sample = [
  '【Vocabulary】', '1. test  /test/', '  noun  an exam [Oxford]',
  '  verb  to check', '2. quick  /kwɪk/', '  adj.  快的',
  '【Phrases in context】', '1. take a test', '  verb example unchanged'
].join('\n');
const {html, secs} = ctx.renderVocabBody(sample);
assert.equal(secs[0].count, 2);
assert.equal(secs[1].count, 1);
assert.equal(html.match(/v-pos /g).length, 3);
assert.match(html, /pos-adjective/);
assert.match(html, /v-ipa/);
assert.match(html, /verb example unchanged/);
assert.doesNotMatch(html, /\[Oxford\]/);
const legacy = ctx.renderVocabBody('free text\n  notes\n1. <img>\n  n.  <script>').html;
assert.match(legacy, /free text/);
assert.match(legacy, /notes/);
assert.doesNotMatch(legacy, /<(img|script)>/);
assert.match(legacy, /&lt;script&gt;/);
