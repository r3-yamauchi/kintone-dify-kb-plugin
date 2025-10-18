(function(PLUGIN_ID) {
  'use strict';

  /*
   * where: kintone デスクトップ レコード詳細画面
   * what: Difyナレッジベース同期ボタンを設置し、レコード内容を送信する
   * why: kintoneデータをDifyと連携させ、最新状態を維持するため
   */

  const DETAIL_EVENT = 'app.record.detail.show';
  const INDEX_EVENT = 'app.record.index.show';
  const BUTTON_ID = 'dify-kb-sync-button';
  const STATUS_ID = 'dify-kb-sync-status';

  function parseBodyFieldConfig(rawConfig) {
    const bodyFields = [];
    if (rawConfig.bodyFields && typeof rawConfig.bodyFields === 'string') {
      try {
        const parsed = JSON.parse(rawConfig.bodyFields);
        if (Array.isArray(parsed)) {
          parsed.forEach((value) => {
            if (typeof value === 'string' && value.length > 0) {
              bodyFields.push(value);
            }
          });
        }
      } catch (error) {
        console.warn('bodyFields設定の解析に失敗しました。', error);
      }
    }

    if (bodyFields.length === 0 && typeof rawConfig.bodyField === 'string' && rawConfig.bodyField.length > 0) {
      bodyFields.push(rawConfig.bodyField);
    }

    return bodyFields;
  }

  const config = kintone.plugin.app.getConfig(PLUGIN_ID) || {};
  const bodyFields = parseBodyFieldConfig(config);
  const logRequestsEnabled = config.logRequests !== 'false';

  if (!config.apiBaseUrl || !config.datasetId || !config.titleField || bodyFields.length === 0) {
    console.warn('Dify KB プラグインの設定が不足しています。アプリ設定画面で再設定してください。');
    return;
  }

  const datasetId = config.datasetId;
  const datasetBaseUrl = `${config.apiBaseUrl.replace(/\/+$/, '')}/v1/datasets/${datasetId}`;
  const proxyBaseUrl = config.proxyBaseUrl || `${config.apiBaseUrl.replace(/\/+$/, '')}/v1/datasets/`;

  function getHeaderSpace(eventType) {
    let element = null;
    if (eventType === DETAIL_EVENT) {
      element = kintone.app.record.getHeaderMenuSpaceElement();
    } else {
      element = kintone.app.getHeaderMenuSpaceElement();
    }
    if (!element) {
      throw new Error('ヘッダーメニュー領域を取得できませんでした。');
    }
    return element;
  }

  function removeExistingControls(spaceElement) {
    const button = document.getElementById(BUTTON_ID);
    if (button && button.parentNode) {
      button.parentNode.removeChild(button);
    }

    const status = document.getElementById(STATUS_ID);
    if (status && status.parentNode) {
      status.parentNode.removeChild(status);
    }
  }

  function createButton() {
    const button = document.createElement('button');
    button.id = BUTTON_ID;
    button.type = 'button';
    button.className = 'dify-sync-button';
    button.textContent = 'Difyナレッジと同期';
    return button;
  }

  function createStatusElement() {
    const status = document.createElement('div');
    status.id = STATUS_ID;
    status.className = 'dify-sync-status';
    return status;
  }

  function setStatus(level, message) {
    const status = document.getElementById(STATUS_ID);
    if (!status) {
      return;
    }
    status.textContent = message;
    status.setAttribute('data-status-level', level);
  }

  function stringifyFieldValue(field) {
    if (!field) {
      return '';
    }
    const { value } = field;
    if (value === null || value === undefined) {
      return '';
    }
    if (Array.isArray(value)) {
      return value.join(', ');
    }
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value);
      } catch (error) {
        console.warn('フィールド値のJSON変換に失敗しました。', error);
        return '';
      }
    }
    return String(value);
  }

  function buildBodyText(record, fieldCodes) {
    return fieldCodes
      .map((fieldCode) => {
        const field = record[fieldCode];
        if (!field) {
          console.warn(`フィールド「${fieldCode}」がレコードに存在しません。`);
          return null;
        }
        const label = field.label || fieldCode;
        const fieldValue = stringifyFieldValue(field);
        if (fieldValue.length === 0) {
          return null;
        }
        return `${label}: ${fieldValue}`;
      })
      .filter((entry) => entry !== null)
      .join('\n');
  }

  function buildDocumentName(recordId, title) {
    const normalizedTitle = title.trim();
    if (normalizedTitle) {
      return `${normalizedTitle} (record:${recordId})`;
    }
    return `Record ${recordId}`;
  }

  function buildRecordUrl(appId, recordId) {
    return `${location.origin}/k/${appId}/show#record=${recordId}`;
  }

  function findField(record, candidates) {
    for (let index = 0; index < candidates.length; index += 1) {
      const code = candidates[index];
      if (record[code]) {
        return record[code];
      }
    }
    return null;
  }

  function formatDateTime(value) {
    if (!value) {
      return '';
    }
    const date = typeof value === 'string' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const mi = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  }

  function resolveUploaderName(record) {
    const candidates = ['更新者', 'Updated_by', 'Modifier', '$updater'];
    const field = findField(record, candidates);
    if (!field || !Array.isArray(field.value) || field.value.length === 0) {
      return 'unknown';
    }
    const first = field.value[0];
    if (first && typeof first.name === 'string' && first.name.length > 0) {
      return first.name;
    }
    if (first && typeof first.code === 'string' && first.code.length > 0) {
      return first.code;
    }
    return 'unknown';
  }

  function resolveUpdatedDate(record) {
    const candidates = ['更新日時', 'Updated_datetime', 'Last_updated_datetime', '$updatedtime'];
    const field = findField(record, candidates);
    if (!field || typeof field.value !== 'string') {
      return '';
    }
    return formatDateTime(field.value);
  }

  function prepareSyncPayload(record, recordId, appId) {
    const titleField = record[config.titleField];
    const titleValue = stringifyFieldValue(titleField).trim();
    const bodyText = buildBodyText(record, bodyFields);
    const hasBodyText = bodyText && bodyText.trim().length > 0;
    if (!titleValue && !hasBodyText) {
      return {
        error: new Error('タイトルと本文の両方が空です。フィールド値を確認してください。')
      };
    }

    const documentName = buildDocumentName(recordId, titleValue || bodyText);
    const nowText = formatDateTime(new Date());
    const lastUpdated = resolveUpdatedDate(record) || nowText;
    const requestBody = {
      name: documentName,
      text: bodyText || titleValue,
      indexing_technique: config.indexingTechnique || 'high_quality',
      process_rule: {
        mode: 'automatic'
      },
      metadata: {
        document_name: titleValue || documentName,
        uploader: resolveUploaderName(record),
        upload_date: nowText,
        last_update_date: lastUpdated,
        source: buildRecordUrl(appId, recordId)
      }
    };

    if (config.docLanguage) {
      requestBody.doc_language = config.docLanguage;
    }

    return {
      titleValue,
      bodyText,
      documentName,
      requestBody
    };
  }

  async function syncRecordCore(record, recordId, appId) {
    const payload = prepareSyncPayload(record, recordId, appId);
    if (payload.error) {
      return {
        success: false,
        error: payload.error
      };
    }

    const { documentName, requestBody } = payload;

    try {
      let documentId = null;
      if (config.documentIdField) {
        const storedField = record[config.documentIdField];
        const storedValue = storedField ? storedField.value : '';
        if (storedValue) {
          documentId = storedValue;
        }
      }

      if (!documentId) {
        documentId = await fetchDocumentIdByName(documentName);
      }

      const response = documentId
        ? await updateDocument(documentId, requestBody)
        : await createDocument(requestBody);

      const newDocumentId = response && response.document && response.document.id;
      if (!newDocumentId) {
        return {
          success: false,
          error: new Error('DifyからドキュメントIDを取得できませんでした。')
        };
      }

      let didUpdateDocumentId = false;
      let saveError = null;
      if (config.documentIdField) {
        try {
          await saveDocumentIdToRecord(recordId, config.documentIdField, newDocumentId);
          didUpdateDocumentId = true;
        } catch (error) {
          saveError = error;
        }
      }

      return {
        success: true,
        documentId: newDocumentId,
        documentName,
        didUpdateDocumentId,
        saveError
      };
    } catch (error) {
      return {
        success: false,
        error
      };
    }
  }

  function proxyRequest(url, method, body) {
    const payload = body ? JSON.stringify(body) : '';
    if (logRequestsEnabled) {
      console.log('Dify APIリクエスト', {
        url,
        method,
        body,
        datasetId
      });
    }
    return new Promise((resolve, reject) => {
      kintone.plugin.app.proxy(
        PLUGIN_ID,
        url,
        method,
        { 'Content-Type': 'application/json' },
        payload,
        (responseBody, status) => {
          const parsedBody = (responseBody && responseBody.length > 0) ? (() => {
            try {
              return JSON.parse(responseBody);
            } catch (error) {
              console.warn('Dify APIレスポンスのJSON解析に失敗しました。', error);
              return null;
            }
          })() : null;

          if (status >= 200 && status < 300) {
            if (logRequestsEnabled) {
              console.log('Dify APIレスポンス', {
                url,
                method,
                status,
                responseBody,
                parsedBody
              });
            }
            resolve(parsedBody || {});
            return;
          }

          const messageFromBody = parsedBody && (parsedBody.message || parsedBody.error || parsedBody.detail);
          const errorMessage = messageFromBody
            ? `Dify API呼び出しが失敗しました: ${messageFromBody}`
            : `Dify API呼び出しが失敗しました (status: ${status})。`;
          console.error('Dify API呼び出しエラー', {
            url,
            method,
            status,
            responseBody,
            parsedBody
          });
          reject(new Error(errorMessage));
        },
        (error) => {
          console.error('Dify API呼び出しで通信エラーが発生しました。', {
            url,
            method,
            error
          });
          reject(new Error(error || 'Dify API呼び出しでエラーが発生しました。'));
        }
      );
    });
  }

  async function fetchDocumentIdByName(documentName) {
    const query = new URLSearchParams({ keyword: documentName, limit: '20', page: '1' });
    const url = `${datasetBaseUrl}/documents?${query.toString()}`;
    const response = await proxyRequest(url, 'GET');
    if (!response || !Array.isArray(response.data)) {
      return null;
    }
    const match = response.data.find((item) => item && item.name === documentName);
    return match ? match.id : null;
  }

  async function createDocument(payload) {
    const url = `${datasetBaseUrl}/document/create-by-text`;
    return proxyRequest(url, 'POST', payload);
  }

  async function updateDocument(documentId, payload) {
    const url = `${datasetBaseUrl}/documents/${documentId}/update-by-text`;
    return proxyRequest(url, 'POST', payload);
  }

  async function saveDocumentIdToRecord(recordId, fieldCode, documentId) {
    if (!fieldCode || !documentId) {
      return;
    }
    const params = {
      app: kintone.app.getId(),
      id: recordId,
      record: {
        [fieldCode]: {
          value: documentId
        }
      }
    };
    await kintone.api(kintone.api.url('/k/v1/record', true), 'PUT', params);
  }

  function ensureProxyConfig() {
    const requiredPrefix = `${config.apiBaseUrl.replace(/\/+$/, '')}/v1/datasets/`;
    if (proxyBaseUrl !== requiredPrefix) {
      console.warn('保存されたProxy設定とAPIベースURLが一致しません。設定画面で再保存してください。');
    }
  }

  async function handleSync(event, button) {
    ensureProxyConfig();

    const record = event.record;
    const recordId = event.recordId;
    const appId = kintone.app.getId();
    button.disabled = true;
    setStatus('info', 'Difyへ同期中...');

    let shouldReloadAfterSave = false;
    try {
      const result = await syncRecordCore(record, recordId, appId);
      if (!result.success) {
        throw result.error;
      }

      if (result.saveError) {
        console.warn('ドキュメントIDの保存に失敗しました。', result.saveError);
        setStatus('info', '同期に成功しましたが、ドキュメントIDの保存に失敗しました。権限を確認してください。');
      } else {
        setStatus('success', '同期が完了しました。');
        if (result.didUpdateDocumentId) {
          shouldReloadAfterSave = true;
        }
      }
    } catch (error) {
      console.error(error);
      setStatus('error', error.message || '同期中にエラーが発生しました。');
    } finally {
      if (shouldReloadAfterSave) {
        setTimeout(() => {
          window.location.reload();
        }, 400);
      } else {
        button.disabled = false;
      }
    }
  }

  async function fetchRecordsByQuery(appId, queryCondition) {
    const params = { app: appId };
    if (queryCondition) {
      params.query = queryCondition;
    }
    const url = kintone.api.url('/k/v1/records', true);
    const response = await kintone.api(url, 'GET', params);
    return Array.isArray(response.records) ? response.records : [];
  }

  async function handleIndexSync(button) {
    ensureProxyConfig();

    button.disabled = true;
    setStatus('info', 'レコードを取得しています...');

    try {
      const appId = kintone.app.getId();
      const queryCondition = kintone.app.getQueryCondition() || '';
      const records = await fetchRecordsByQuery(appId, queryCondition);

      if (records.length === 0) {
        setStatus('info', '同期対象のレコードがありません。');
        return;
      }

      let successCount = 0;
      const errors = [];

      for (let index = 0; index < records.length; index += 1) {
        const record = records[index];
        const recordIdField = record.$id;
        const recordId = recordIdField && recordIdField.value;
        if (!recordId) {
          errors.push(`レコード${index + 1}のIDが取得できませんでした。`);
          continue;
        }

        setStatus('info', `Difyへ同期中... (${index + 1}/${records.length})`);
        const result = await syncRecordCore(record, recordId, appId);
        if (!result.success) {
          console.error(result.error);
          errors.push(`レコードID ${recordId}: ${result.error.message || '同期に失敗しました。'}`);
          continue;
        }

        successCount += 1;
        if (result.saveError) {
          console.warn('ドキュメントIDの保存に失敗しました。', result.saveError);
          errors.push(`レコードID ${recordId}: ドキュメントIDの保存に失敗しました。`);
        }
      }

      if (errors.length === 0) {
        setStatus('success', `同期が完了しました (${successCount}/${records.length})。`);
      } else {
        setStatus('info', `同期が完了しました (${successCount}/${records.length})。一部でエラーが発生しました。詳細はコンソールを参照してください。`);
      }
    } catch (error) {
      console.error(error);
      setStatus('error', error.message || 'レコード取得または同期処理でエラーが発生しました。');
    } finally {
      button.disabled = false;
    }
  }

  function renderControls(eventType, event) {
    const space = getHeaderSpace(eventType);
    removeExistingControls(space);

    const button = createButton();
    const status = createStatusElement();

    if (eventType === DETAIL_EVENT) {
      button.addEventListener('click', () => {
        void handleSync(event, button);
      });
    } else {
      button.addEventListener('click', () => {
        void handleIndexSync(button);
      });
    }

    space.appendChild(button);
    space.appendChild(status);

    setStatus('idle', 'Dify同期の準備ができました。');

    return event;
  }

  kintone.events.on(DETAIL_EVENT, (event) => {
    return renderControls(DETAIL_EVENT, event);
  });

  kintone.events.on(INDEX_EVENT, (event) => {
    return renderControls(INDEX_EVENT, event);
  });
})(kintone.$PLUGIN_ID);
