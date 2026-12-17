function connectHotkeys(send) {
  const toggle = $('#hotkey-toggle'), editor = $('#hotkey-editor');
  const player = {
    play: ['Воспроизведение / пауза', 'Play / pause'],
    previous: ['Предыдущий трек', 'Previous track'],
    next: ['Следующий трек', 'Next track'],
    volumeDown: ['Тише', 'Volume down'],
    volumeUp: ['Громче', 'Volume up'],
    mute: ['Выключить / вернуть звук', 'Mute / unmute'],
    like: ['Поставить / убрать лайк', 'Like / unlike'],
  };
  const labels = {
    ...player,
    slower: ['Скорость −0,01×', 'Speed −0.01×'],
    faster: ['Скорость +0,01×', 'Speed +0.01×'],
    normal: ['Скорость 1×', 'Speed 1×'],
    preset1: ['Пресет скорости 1', 'Speed preset 1'],
    preset2: ['Пресет скорости 2', 'Speed preset 2'],
    preset3: ['Пресет скорости 3', 'Speed preset 3'],
    start: ['Старт / стоп обработки', 'Start / stop processing'],
    reset: ['Сброс задержки', 'Reset delay'],
  };
  const names = {
    32: 'Space', 33: 'PgUp', 34: 'PgDn', 35: 'End', 36: 'Home', 37: '←', 38: '↑', 39: '→', 40: '↓', 45: 'Ins',
    106: 'Num *', 107: 'Num +', 109: 'Num −', 110: 'Num .', 111: 'Num /',
    186: ';', 187: '=', 188: ',', 189: '−', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'",
  };
  function keyName(key) {
    if ((key >= 48 && key <= 57) || (key >= 65 && key <= 90)) return String.fromCharCode(key);
    if (key >= 96 && key <= 105) return `Num ${key - 96}`;
    if (key >= 112 && key <= 135 && key !== 123) return `F${key - 111}`;
    return names[key];
  }
  function format(code) {
    if (!code) return bilingual('Не назначено', 'Not set');
    return [code & 2 && 'Ctrl', code & 1 && 'Alt', code & 4 && 'Shift', keyName(code >> 16)].filter(Boolean).join(' + ');
  }

  let state, recording, warning, blockedReset;
  const rows = new Map();
  function render() {
    if (!state) return;
    toggle.setAttribute('aria-checked', state.enabled);
    editor.hidden = !state.enabled;
    for (const [action, { label, button, status }] of rows) {
      label.textContent = bilingual(...labels[action]);
      button.textContent = recording === action ? bilingual('Нажмите клавиши…', 'Press keys…') : format(state.bindings[action]);
      button.toggleAttribute('data-recording', recording === action);
      const conflict = blockedReset === action && duplicateWarning(action, state.defaults[action]);
      status.textContent = recording === action ? warning || '' : conflict ||
        (state.conflicts.includes(action) ? bilingual('Сочетание занято', 'Shortcut in use') : '');
    }
  }
  function finish(code, action = recording) {
    if (!action) return;
    recording = null;
    blockedReset = null;
    if (code !== undefined) state.bindings[action] = code;
    render();
    send('hotkeys', code === undefined ? 'cancel' : { enabled: true, bindings: state.bindings });
  }
  function duplicateWarning(action, code) {
    const other = Object.keys(labels).find(name => name !== action && state.bindings[name] === code);
    return other && bilingual('Уже назначено: ', 'Already used: ') + bilingual(...labels[other]);
  }
  for (const action of Object.keys(labels)) {
    const row = document.createElement('div'), label = document.createElement('span');
    const status = document.createElement('small'), button = document.createElement('button');
    row.className = 'field';
    label.id = `key-${action}`;
    button.id = `hotkey-${action}`;
    button.className = 'action';
    button.setAttribute('aria-labelledby', `${label.id} ${button.id}`);
    status.setAttribute('role', 'status');
    button.onclick = () => {
      if (recording === action) return finish();
      recording = action;
      blockedReset = null;
      warning = '';
      send('hotkeys', 'record');
      render();
    };
    button.oncontextmenu = event => {
      event.preventDefault();
      const code = state.defaults[action];
      if (!duplicateWarning(action, code)) return finish(code, action);
      finish();
      blockedReset = action;
      render();
    };
    button.onblur = () => { if (recording === action) finish(); };
    button.onkeydown = event => {
      if (recording !== action) return;
      if (event.key === 'Tab') return finish();
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
      if (event.key === 'Escape') return finish();
      if (event.key === 'Delete' || event.key === 'Backspace') return finish(0);
      // WebView2 on Windows exposes the virtual key even with a Cyrillic layout.
      const key = event.keyCode, code = (key << 16) | (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.shiftKey ? 4 : 0);
      if (event.metaKey || !keyName(key) || (!(code & 3) && (key < 112 || key > 135)))
        warning = bilingual('Используйте Ctrl, Alt или F1–F11', 'Use Ctrl, Alt or F1–F11');
      else {
        warning = duplicateWarning(action, code);
        if (!warning) return finish(code);
      }
      render();
    };
    row.append(label, button, status);
    $(Object.hasOwn(player, action) ? '#hotkey-player' : '#hotkey-processing').append(row);
    rows.set(action, { label, button, status });
  }
  window.addEventListener('blur', () => finish());
  language.addEventListener('change', render);
  toggle.onclick = () => send('hotkeys', { enabled: !state.enabled, bindings: state.bindings });
  $('#hotkey-defaults').onclick = () => send('hotkeys', { enabled: true });
  return data => {
    state = data;
    render();
  };
}
