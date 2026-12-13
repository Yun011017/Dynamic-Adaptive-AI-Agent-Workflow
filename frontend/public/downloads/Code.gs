/** Deploy once as a Web App, executing as the owner. See README.md. */
function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function validateSpec_(spec) {
  if (!spec || typeof spec.description !== 'string' || !spec.description.trim() ||
      spec.description.length > 2000 || !Array.isArray(spec.questions) ||
      spec.questions.length < 2 || spec.questions.length > 8 ||
      Utilities.newBlob(JSON.stringify(spec)).getBytes().length > 6000) throw new Error('Invalid form definition');
  const titles = new Set();
  spec.questions.forEach(function (question) {
    if (typeof question.title !== 'string' || !question.title.trim() || question.title.length > 150 ||
        titles.has(question.title) || ['時間戳記', '是否是社員', '文案來源'].includes(question.title) ||
        !['text', 'paragraph', 'multiple_choice', 'checkbox'].includes(question.type) ||
        typeof question.required !== 'boolean' || !Array.isArray(question.options)) throw new Error('Invalid question');
    titles.add(question.title);
    const choice = ['multiple_choice', 'checkbox'].includes(question.type);
    if ((choice && (question.options.length < 2 || question.options.length > 10)) ||
        (!choice && question.options.length) || new Set(question.options).size !== question.options.length ||
        question.options.some(function (option) { return typeof option !== 'string' || !option.trim() || option.length > 100; })) {
      throw new Error('Invalid choices');
    }
  });
  const first = spec.questions[0], second = spec.questions[1];
  if (first.title !== '姓名' || first.type !== 'text' || !first.required ||
      second.title !== '是否為社員' || second.type !== 'multiple_choice' || !second.required ||
      JSON.stringify(second.options) !== JSON.stringify(['是', '否'])) throw new Error('Missing required questions');
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let locked = false;
  let stage = 'INVALID_REQUEST';
  try {
    const input = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const secret = props.getProperty('FACTORY_SECRET');
    stage = 'FACTORY_AUTH_FAILED';
    if (!secret || secret.length < 32 || input.secret !== secret) throw new Error('Unauthorized');
    const spreadsheetId = props.getProperty('SPREADSHEET_ID');
    stage = 'SPREADSHEET_NOT_CONFIGURED';
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(spreadsheetId || '')) throw new Error('Missing spreadsheet configuration');
    stage = 'INVALID_REQUEST';
    if (!/^generated-\d+-[0-9a-f-]{36}$/.test(input.source_id) ||
        Object.prototype.hasOwnProperty.call(input, 'spreadsheet_id') ||
        Object.prototype.hasOwnProperty.call(input, 'copy_source') ||
        typeof input.name !== 'string' || !input.name.trim() || input.name.length > 255) {
      throw new Error('Invalid request');
    }
    stage = 'FORM_SPEC_INVALID';
    if (input.form_spec) validateSpec_(input.form_spec);
    stage = 'FACTORY_BUSY';
    lock.waitLock(20000);
    locked = true;
    const key = 'source:' + input.source_id;
    let record = JSON.parse(props.getProperty(key) || 'null');
    stage = 'REQUEST_CONFLICT';
    if (record && (record.name !== input.name)) {
      throw new Error('Request identity conflict');
    }
    // Check destination access before creating any form. Never change existing sheet data/timezone.
    stage = 'SPREADSHEET_ACCESS_FAILED';
    const spreadsheet = SpreadsheetApp.openById(record ? record.spreadsheet_id : spreadsheetId);
    let form;
    if (!record) {
      stage = 'FORM_CREATE_FAILED';
      form = FormApp.create(input.name, false);
      record = {form_id: form.getId(), spreadsheet_id: spreadsheet.getId(),
                name: input.name,
                form_spec: input.form_spec || null,
                read_token: Utilities.getUuid() + Utilities.getUuid(), ready: false};
      // Save immediately so a timeout/retry resumes this form rather than creating another.
      stage = 'FORM_STATE_SAVE_FAILED';
      props.setProperty(key, JSON.stringify(record));
    } else {
      stage = 'FORM_ACCESS_FAILED';
      form = FormApp.openById(record.form_id);
    }
    if (!record.ready) {
      stage = 'FORM_ITEMS_READ_FAILED';
      const items = form.getItems();
      // Reapply each question on retry: a prior call may have created an item
      // but failed before setting its title or choices.
      stage = 'FORM_NAME_QUESTION_FAILED';
      const nameItem = items[0] ? items[0].asTextItem() : form.addTextItem();
      nameItem.setTitle('姓名').setRequired(true);
      stage = 'FORM_MEMBER_QUESTION_FAILED';
      const memberItem = items[1] ? items[1].asMultipleChoiceItem() : form.addMultipleChoiceItem();
      memberItem.setTitle('是否為社員').setChoiceValues(['是', '否']).setRequired(true);
      if (record.form_spec) {
        stage = 'FORM_DESCRIPTION_FAILED';
        form.setDescription(record.form_spec.description);
        stage = 'FORM_EXTRA_QUESTION_FAILED';
        const methods = {text: ['addTextItem', 'asTextItem'], paragraph: ['addParagraphTextItem', 'asParagraphTextItem'],
          multiple_choice: ['addMultipleChoiceItem', 'asMultipleChoiceItem'], checkbox: ['addCheckboxItem', 'asCheckboxItem']};
        record.form_spec.questions.slice(2).forEach(function (question, offset) {
          const index = offset + 2;
          const method = methods[question.type];
          const item = items[index] ? items[index][method[1]]() : form[method[0]]();
          item.setTitle(question.title).setRequired(question.required);
          if (question.options.length) item.setChoiceValues(question.options);
        });
      }
      // New forms already default to no email collection, no one-response
      // restriction, and no public response summary. Avoid redundant setters.
      // Google throws when a new form has no response destination. This is
      // the expected first-link state, not a failed authorization check.
      stage = 'FORM_DESTINATION_FAILED';
      let destinationId = null;
      try {
        destinationId = form.getDestinationId();
      } catch (error) {
        // setDestination below will verify actual write access and report errors.
      }
      if (destinationId !== spreadsheet.getId()) {
        form.setDestination(FormApp.DestinationType.SPREADSHEET, spreadsheet.getId());
      }
      stage = 'FORM_PUBLISH_FAILED';
      form.setPublished(true);
      form.setAcceptingResponses(true);
      record.ready = true;
      stage = 'FORM_STATE_SAVE_FAILED';
      props.setProperty(key, JSON.stringify(record));
    }
    stage = 'FORM_LINKS_FAILED';
    return json_({success: true, data: {
      form_url: form.getPublishedUrl(), form_edit_url: form.getEditUrl(),
      spreadsheet_id: spreadsheet.getId(), spreadsheet_url: spreadsheet.getUrl(),
      form_spec: record.form_spec || null,
      copy_source: record.copy_source || null, read_token: record.read_token
    }});
  } catch (error) {
    // Never return Google exceptions, request secrets, or sheet contents.
    console.error('Form factory failed at stage: ' + stage);
    return json_({success: false, error: stage});
  } finally {
    if (locked) lock.releaseLock();
  }
}

/** Run manually in the editor once to authorize and check settings. Creates no form. */
function checkSetup() {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('FACTORY_SECRET') || '';
  const spreadsheetId = props.getProperty('SPREADSHEET_ID') || '';
  const result = {secretConfigured: secret.length >= 32,
                  spreadsheetIdValid: /^[A-Za-z0-9_-]{20,200}$/.test(spreadsheetId),
                  spreadsheetAccessible: false};
  if (result.spreadsheetIdValid) {
    try {
      SpreadsheetApp.openById(spreadsheetId).getSheets();
      result.spreadsheetAccessible = true;
    } catch (error) {
      result.error = 'SPREADSHEET_ACCESS_FAILED';
    }
  }
  console.log(JSON.stringify(result));
  return result;
}

function doGet(e) {
  try {
    const params = e.parameter || {};
    if (!/^generated-\d+-[0-9a-f-]{36}$/.test(params.source_id || '')) throw new Error('Invalid source');
    const record = JSON.parse(PropertiesService.getScriptProperties().getProperty('source:' + params.source_id) || 'null');
    if (!record || !record.ready || !params.token || params.token !== record.read_token) throw new Error('Unauthorized');
    const spreadsheet = SpreadsheetApp.openById(record.spreadsheet_id);
    // Each generated form gets its own response tab, even in a shared spreadsheet.
    const sheet = spreadsheet.getSheets().find(function (item) {
      const url = item.getFormUrl();
      return url && url.indexOf('/d/' + record.form_id + '/') !== -1;
    });
    if (!sheet) throw new Error('Response sheet unavailable');
    const values = sheet.getDataRange().getValues();
    const headers = values.shift();
    const nameIndex = headers.indexOf('姓名');
    const memberIndex = headers.indexOf('是否為社員');
    if (nameIndex < 0 || memberIndex < 0) throw new Error('Required columns missing');
    const rows = values.filter(function (row) { return row[0] !== ''; }).map(function (row) {
      if (!(row[0] instanceof Date)) throw new Error('Invalid timestamp');
      // Stable importer field names; the public form still says 「是否為社員」.
      const answers = {'時間戳記': row[0].toISOString(), '姓名': row[nameIndex], '是否是社員': row[memberIndex]};
      if (record.form_spec) record.form_spec.questions.slice(2).forEach(function (question) {
        const index = headers.indexOf(question.title);
        if (index < 0) throw new Error('Question column missing');
        const value = row[index];
        answers[question.title] = value instanceof Date ? value.toISOString() : value;
      });
      return answers;
    });
    if (record.copy_source) {
      const groups = {};
      groups[record.copy_source] = rows;
      return json_({success: true, data: groups});
    }
    const outputHeaders = ['時間戳記', '姓名', '是否是社員'].concat(
      record.form_spec ? record.form_spec.questions.slice(2).map(function (question) { return question.title; }) : []);
    return json_([outputHeaders].concat(rows.map(function (row) {
      return outputHeaders.map(function (header) { return row[header]; });
    })));
  } catch (error) {
    return json_({success: false, error: 'FORM_READ_FAILED'});
  }
}
