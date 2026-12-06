// Offline contract test: node --test backend/google_apps_script/Code.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
  const properties = new Map([['FACTORY_SECRET', 's'.repeat(32)], ['SPREADSHEET_ID', 'a'.repeat(30)]]);
  const forms = new Map();
  const tabs = [];
  let failDestination = false;
  let failMemberChoices = false;
  let failPublish = false;
  const spreadsheet = { getId: () => 'a'.repeat(30),
    getUrl: () => 'https://docs.google.com/spreadsheets/d/' + 'a'.repeat(30) + '/edit',
    getSheets: () => tabs };
  const context = vm.createContext({ Date, JSON,
    ContentService: { MimeType: { JSON: 'json' },
      createTextOutput: (value) => ({ setMimeType: () => JSON.parse(value) }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => properties.get(key), setProperty: (key, value) => properties.set(key, value) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    SpreadsheetApp: { openById: () => spreadsheet },
    Utilities: { getUuid: () => '12345678-1234-4234-8234-123456789abc',
      newBlob: (value) => ({ getBytes: () => Buffer.from(value) }) },
    FormApp: { DestinationType: { SPREADSHEET: 'sheet' }, openById: (id) => forms.get(id),
      create: (name) => {
        const id = 'form' + forms.size;
        const items = [];
        function item() {
          const value = { setTitle(title) { this.title = title; return this; },
            setRequired(required) { this.required = required; return this; },
            setChoiceValues(choices) {
              if (failMemberChoices) throw Error('temporary choices failure');
              this.choices = choices; return this;
            }, asTextItem() { return this; }, asMultipleChoiceItem() { return this; },
            asParagraphTextItem() { return this; }, asCheckboxItem() { return this; } };
          items.push(value);
          return value;
        }
        const form = { getId: () => id, getItems: () => [...items], addTextItem: item, addMultipleChoiceItem: item,
          addParagraphTextItem: item, addCheckboxItem: item, setDescription(value) { this.description = value; },
          setPublished() { if (failPublish) throw Error('temporary publication error'); },
          setAcceptingResponses() {}, getDestinationId() {
            if (!this.destination) throw Error('No response destination configured');
            return this.destination;
          },
          setDestination(type, destination) {
            if (failDestination) throw Error('temporary destination error');
            this.destination = destination;
            tabs.push({ getFormUrl: () => 'https://docs.google.com/forms/d/' + id + '/edit',
              getDataRange: () => ({ getValues: () => [
                ['Timestamp', ...items.map((item) => item.title)],
                [new Date('2026-12-06T02:00:00Z'), ...items.map((item, index) => index === 0 ? '測試' : index === 1 ? '是' : '測試答案')]] }) });
          },
          getPublishedUrl: () => 'https://docs.google.com/forms/d/e/' + id + '/viewform',
          getEditUrl: () => 'https://docs.google.com/forms/d/' + id + '/edit' };
        forms.set(id, form);
        return form;
      } }
  });
  vm.runInContext(fs.readFileSync(__dirname + '/Code.gs', 'utf8'), context);
  const input = { source_id: 'generated-1-12345678-1234-4234-8234-123456789abc',
    secret: 's'.repeat(32), name: '報名' };
  return { forms, input, context, fail(value) { failDestination = value; },
    tabs, failPublish(value) { failPublish = value; },
    failChoices(value) { failMemberChoices = value; },
    post: (changes = {}) => context.doPost({ postData: { contents: JSON.stringify({ ...input, ...changes }) } }) };
}

test('creation authenticates, retries resume partial forms, and only the source token reads its responses', () => {
  const h = harness();
  assert.deepEqual(JSON.parse(JSON.stringify(h.context.checkSetup())), {
    secretConfigured: true, spreadsheetIdValid: true, spreadsheetAccessible: true });
  assert.equal(h.post({ secret: 'wrong' }).success, false);
  assert.equal(h.post({ secret: 'wrong' }).error, 'FACTORY_AUTH_FAILED');
  assert.equal(h.forms.size, 0);
  assert.equal(h.post({ spreadsheet_id: 'b'.repeat(30) }).success, false);
  assert.equal(h.forms.size, 0);
  h.fail(true);
  assert.equal(h.post().error, 'FORM_DESTINATION_FAILED');
  assert.equal(h.forms.size, 1);
  h.fail(false);
  const result = h.post();
  assert.equal(result.success, true);
  assert.equal(h.post().data.form_url, result.data.form_url);
  assert.equal(h.forms.size, 1);
  const items = h.forms.values().next().value.getItems();
  assert.deepEqual(items.map((item) => item.title), ['姓名', '是否為社員']);
  assert.ok(items.every((item) => item.required));
  assert.equal(h.post({ copy_source: '人工' }).success, false);
  assert.equal(h.context.doGet({ parameter: { source_id: h.input.source_id, token: 'wrong' } }).success, false);
  const response = h.context.doGet({ parameter: { source_id: h.input.source_id, token: result.data.read_token } });
  assert.deepEqual(response, [['時間戳記', '姓名', '是否是社員'], ['2026-12-06T02:00:00.000Z', '測試', '是']]);
  assert.equal(JSON.stringify(response).includes('read_token'), false);
});

test('retry completes partially configured questions without duplicating them', () => {
  const h = harness();
  h.failChoices(true);
  assert.equal(h.post().error, 'FORM_MEMBER_QUESTION_FAILED');
  assert.equal(h.forms.size, 1);
  h.failChoices(false);
  assert.equal(h.post().success, true);
  const items = h.forms.values().next().value.getItems();
  assert.equal(items.length, 2);
  assert.deepEqual(Array.from(items[1].choices), ['是', '否']);
  assert.ok(items.every((item) => item.required));
});

test('first-link handles missing destination and publication retry preserves the response tab', () => {
  const h = harness();
  h.failPublish(true);
  assert.equal(h.post().error, 'FORM_PUBLISH_FAILED');
  assert.equal(h.tabs.length, 1);
  h.failPublish(false);
  assert.equal(h.post().success, true);
  assert.equal(h.tabs.length, 1);
  assert.equal(h.forms.size, 1);
});

test('LLM description and questions survive retries and extra answers are exported', () => {
  const h = harness();
  const spec = { description: '工作坊報名說明', questions: [
    { title: '姓名', type: 'text', required: true, options: [] },
    { title: '是否為社員', type: 'multiple_choice', required: true, options: ['是', '否'] },
    { title: '學習期待', type: 'paragraph', required: false, options: [] },
    { title: '興趣領域', type: 'checkbox', required: false, options: ['程式', '硬體'] }
  ] };
  h.failPublish(true);
  assert.equal(h.post({ form_spec: spec }).error, 'FORM_PUBLISH_FAILED');
  h.failPublish(false);
  const response = h.post({ form_spec: { ...spec, description: 'changed on retry' } });
  assert.equal(response.success, true);
  assert.equal(response.data.form_spec.description, spec.description);
  const form = h.forms.values().next().value;
  assert.equal(form.description, spec.description);
  assert.equal(form.getItems().length, 4);
  const exported = h.context.doGet({ parameter: { source_id: h.input.source_id, token: response.data.read_token } });
  assert.deepEqual(exported[0], ['時間戳記', '姓名', '是否是社員', '學習期待', '興趣領域']);
  assert.equal(exported[1][3], '測試答案');
  const invalid = harness();
  assert.equal(invalid.post({ form_spec: { ...spec, questions: [...spec.questions, spec.questions[2]] } }).error, 'FORM_SPEC_INVALID');
  assert.equal(invalid.forms.size, 0);
});
