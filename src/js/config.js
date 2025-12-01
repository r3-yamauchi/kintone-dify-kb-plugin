(function(PLUGIN_ID) {
  'use strict';

  const DEFAULT_BASE_URL = 'https://api.dify.ai';
  const DATASET_PATH_SUFFIX = '/v1/datasets/';
  const SUPPORTED_TITLE_TYPES = new Set([
    'SINGLE_LINE_TEXT',
    'MULTI_LINE_TEXT',
    'RICH_TEXT',
    'NUMBER',
    'CALC',
    'LINK',
    'DATE',
    'DATETIME'
  ]);
  const SUPPORTED_BODY_TYPES = new Set([
    'SINGLE_LINE_TEXT',
    'MULTI_LINE_TEXT',
    'RICH_TEXT',
    'NUMBER',
    'CALC',
    'DATE',
    'DATETIME',
    'TIME',
    'DROP_DOWN',
    'RADIO_BUTTON',
    'CHECK_BOX',
    'MULTI_SELECT'
  ]);
  const SUPPORTED_ID_TYPES = new Set([
    'SINGLE_LINE_TEXT'
  ]);
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const API_KEY_PATTERN = /^[0-9a-zA-Z-]+$/;

  const elements = {
    apiBaseUrl: document.getElementById('api-base-url'),
    datasetId: document.getElementById('dataset-id'),
    apiKey: document.getElementById('api-key'),
    apiKeyReset: document.getElementById('api-key-reset'),
    apiKeyNote: document.getElementById('api-key-note'),
    titleField: document.getElementById('title-field'),
    bodyFields: document.getElementById('body-fields'),
    documentIdField: document.getElementById('document-id-field'),
    indexingTechnique: document.getElementById('indexing-technique'),
    docLanguage: document.getElementById('doc-language'),
    logRequests: document.getElementById('log-requests'),
    submit: document.getElementById('plugin-submit'),
    cancel: document.getElementById('plugin-cancel')
  };

  const storedConfig = kintone.plugin.app.getConfig(PLUGIN_ID) || {};
  const storedHasSavedApiKey = storedConfig.hasSavedApiKey === 'true';
  let hasSavedApiKey = storedHasSavedApiKey;

  function updateApiKeyNote() {
    elements.apiKeyNote.style.display = hasSavedApiKey ? 'block' : 'none';
  }

  function normalizeBaseUrl(input) {
    if (!input) {
      return DEFAULT_BASE_URL;
    }
    return input.replace(/\/+$/, '');
  }

  function buildProxyBaseUrl(baseUrl) {
    const normalized = normalizeBaseUrl(baseUrl);
    return normalized + DATASET_PATH_SUFFIX;
  }

  function createOption(option) {
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = option.label;
    if (option.disabled) {
      element.disabled = true;
    }
    return element;
  }

  function populateSelect(selectElement, options, emptyLabel) {
    selectElement.innerHTML = '';
    if (emptyLabel) {
      selectElement.appendChild(createOption({ value: '', label: emptyLabel }));
    }
    options.forEach((option) => {
      selectElement.appendChild(createOption(option));
    });
  }

  function mapFieldOptions(fields, allowedTypes) {
    return fields
      .filter((field) => allowedTypes.has(field.type))
      .map((field) => ({
        value: field.code,
        label: `${field.label || field.code} (${field.code})`
      }));
  }

  function getSelectedValues(selectElement) {
    return Array.from(selectElement.selectedOptions)
      .map((option) => option.value)
      .filter((value) => Boolean(value));
  }

  function parseStoredBodyFields(config) {
    if (config.bodyFields) {
      try {
        const parsed = JSON.parse(config.bodyFields);
        if (Array.isArray(parsed)) {
          return parsed.filter((value) => typeof value === 'string' && value.length > 0);
        }
      } catch (error) {
        console.warn('保存済みbodyFieldsの解析に失敗しました。', error);
      }
    }

    if (config.bodyField && typeof config.bodyField === 'string') {
      return [config.bodyField];
    }

    return [];
  }

  async function fetchFormFields() {
    const params = {
      app: kintone.app.getId()
    };
    const url = kintone.api.url('/k/v1/preview/app/form/fields', true);
    const response = await kintone.api(url, 'GET', params);
    return Object.values(response.properties);
  }

  function setProxyConfig(url, method, headers) {
    return new Promise((resolve, reject) => {
      kintone.plugin.app.setProxyConfig(
        url,
        method,
        headers,
        {},
        () => resolve(),
        (error) => reject(error)
      );
    });
  }

  function validateConfig(values) {
    if (!values.apiBaseUrl) {
      throw new Error('APIベースURLを入力してください。');
    }
    if (!values.datasetId) {
      throw new Error('Dataset IDを入力してください。');
    }
    if (!UUID_PATTERN.test(values.datasetId)) {
      throw new Error('Dataset IDは8-4-4-4-12のUUID形式で入力してください。');
    }
    if (!values.titleField) {
      throw new Error('タイトルに使用するフィールドを選択してください。');
    }
    if (!values.bodyFields || values.bodyFields.length === 0) {
      throw new Error('本文に使用するフィールドを1つ以上選択してください。');
    }
    const apiKeyRequired = !values.hasSavedApiKey || values.apiKey.length > 0;
    if (values.baseUrlChanged && values.apiKey.length === 0) {
      throw new Error('APIベースURLを変更する場合はAPIキーを再入力してください。');
    }
    if (apiKeyRequired && !values.apiKey) {
      throw new Error('APIキーを入力してください。');
    }
    if (values.apiKey && !API_KEY_PATTERN.test(values.apiKey)) {
      throw new Error('APIキーは半角英数字のみ入力してください。');
    }
  }

  async function handleSave() {
    try {
      const rawBaseUrl = elements.apiBaseUrl.value.trim();
      const apiBaseUrl = normalizeBaseUrl(rawBaseUrl);
      const datasetId = elements.datasetId.value.trim().toLowerCase();
      const apiKey = elements.apiKey.value.trim();
      const titleField = elements.titleField.value;
      const bodyFields = getSelectedValues(elements.bodyFields);
      const documentIdField = elements.documentIdField.value;
      const indexingTechnique = elements.indexingTechnique.value;
      const docLanguage = elements.docLanguage.value.trim();
      const logRequests = elements.logRequests.checked;
      const hadSavedApiKey = hasSavedApiKey;
      const apiKeyInput = elements.apiKey.value.trim();
      const willUpdateApiKey = apiKeyInput.length > 0;
      const nextHasSavedApiKey = hadSavedApiKey || willUpdateApiKey;
      const baseUrlChanged =
        normalizeBaseUrl(rawBaseUrl) !== normalizeBaseUrl(storedConfig.apiBaseUrl || DEFAULT_BASE_URL);

      const values = {
        apiBaseUrl,
        datasetId,
        apiKey: apiKeyInput,
        hasSavedApiKey: nextHasSavedApiKey,
        baseUrlChanged,
        titleField,
        bodyFields
      };
      validateConfig(values);

      const proxyBaseUrl = buildProxyBaseUrl(apiBaseUrl);
      if (willUpdateApiKey) {
        const headers = {
          Authorization: `Bearer ${apiKeyInput}`,
          'Content-Type': 'application/json'
        };
        await setProxyConfig(proxyBaseUrl, 'POST', headers);
        await setProxyConfig(proxyBaseUrl, 'GET', headers);
      }

      const configToSave = {
        apiBaseUrl,
        datasetId,
        titleField,
        bodyFields: JSON.stringify(bodyFields),
        indexingTechnique,
        proxyBaseUrl,
        logRequests: logRequests ? 'true' : 'false',
        hasSavedApiKey: nextHasSavedApiKey ? 'true' : 'false'
      };
      if (documentIdField) {
        configToSave.documentIdField = documentIdField;
      }
      if (docLanguage) {
        configToSave.docLanguage = docLanguage;
      }

      kintone.plugin.app.setConfig(configToSave, () => {
        hasSavedApiKey = nextHasSavedApiKey;
        alert('設定を保存しました。アプリを更新してください。');
        window.location.href = `/k/admin/app/${kintone.app.getId()}/plugin/`;
      });
    } catch (error) {
      alert(error.message || '設定の保存に失敗しました。ブラウザーのコンソールを確認してください。');
    }
  }

  function handleCancel() {
    window.location.href = `/k/admin/app/${kintone.app.getId()}/plugin/`;
  }

  async function handleResetApiKey() {
    const shouldConfirm = hasSavedApiKey;
    if (!shouldConfirm) {
      elements.apiKey.value = '';
      updateApiKeyNote();
      return;
    }

    const message = '保存されている APIキーの情報を消去します。よろしいですか？';
    let confirmed = false;

    if (typeof kintone.showConfirmDialog === 'function') {
      try {
        const result = await kintone.showConfirmDialog({
          body: message,
          showOkButton: true,
          showCancelButton: true,
          showCloseButton: true
        });
        confirmed = result === 'OK' || (result && result.result === 'OK');
      } catch (error) {
        console.warn('kintone.showConfirmDialogの表示に失敗しました。window.confirmにフォールバックします。', error);
      }
    }

    if (!confirmed) {
      confirmed = window.confirm(message);
    }

    if (confirmed) {
      hasSavedApiKey = false;
      elements.apiKey.value = '';
      updateApiKeyNote();
    }
  }

  async function initialize() {
    try {
      const fields = await fetchFormFields();
      const titleOptions = mapFieldOptions(fields, SUPPORTED_TITLE_TYPES);
      const bodyOptions = mapFieldOptions(fields, SUPPORTED_BODY_TYPES);
      const idOptions = mapFieldOptions(fields, SUPPORTED_ID_TYPES);

      if (titleOptions.length === 0 || bodyOptions.length === 0) {
        throw new Error('タイトルまたは本文に割り当て可能なフィールドが見つかりません。');
      }

      populateSelect(elements.titleField, titleOptions, '選択してください');
      populateSelect(elements.bodyFields, bodyOptions);
      populateSelect(elements.documentIdField, [{ value: '', label: '未選択' }].concat(idOptions));

      const apiBaseUrl = storedConfig.apiBaseUrl ? storedConfig.apiBaseUrl : DEFAULT_BASE_URL;
      const datasetId = storedConfig.datasetId || '';
      const titleField = storedConfig.titleField || '';
      const bodyFields = parseStoredBodyFields(storedConfig);
      const docIdField = storedConfig.documentIdField || '';
      const indexingTechnique = storedConfig.indexingTechnique || 'high_quality';
      const docLanguage = storedConfig.docLanguage || '';
      const logRequests = storedConfig.logRequests !== 'false';

      elements.apiBaseUrl.value = apiBaseUrl;
      elements.datasetId.value = datasetId;
      elements.indexingTechnique.value = indexingTechnique;
      elements.docLanguage.value = docLanguage;
      elements.logRequests.checked = logRequests;
      updateApiKeyNote();
      if (!hasSavedApiKey) {
        elements.apiKey.value = '';
      }

      if (titleField) {
        elements.titleField.value = titleField;
      }
      if (bodyFields.length > 0) {
        Array.from(elements.bodyFields.options).forEach((option) => {
          option.selected = bodyFields.includes(option.value);
        });
      }
      if (docIdField) {
        elements.documentIdField.value = docIdField;
      }

    } catch (error) {
      console.error(error);
      alert(error.message || '設定の読み込みに失敗しました。管理権限とフィールド設定を確認してください。');
    }
  }

  function bindEvents() {
    elements.submit.addEventListener('click', handleSave);
    elements.cancel.addEventListener('click', handleCancel);
    elements.apiKeyReset.addEventListener('click', handleResetApiKey);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bindEvents();
      void initialize();
    });
  } else {
    bindEvents();
    void initialize();
  }
})(kintone.$PLUGIN_ID);
