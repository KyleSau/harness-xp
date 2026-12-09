import React, { useState, useEffect, useRef } from 'react';
import styled from 'styled-components';

import { WindowDropDowns } from 'components';
import dropDownData from './dropDownData';
import { harness, desktop } from 'harness/bridge';

// Notepad opens and saves real files: the ones on the XP desktop (a folder on disk). `file` is a path inside it.
export default function Notepad({ onClose, file: opened, name: openedName }) {
  const [docText, setDocText] = useState('');
  const [wordWrap, setWordWrap] = useState(false);
  const [file, setFile] = useState(opened || '');
  const [name, setName] = useState(openedName || '');
  const [dirty, setDirty] = useState(false);
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false); // the Save As bar
  const nameBox = useRef(null);

  useEffect(() => {
    if (!opened) return;
    harness.files.read(opened).then(r => {
      if (!r || r.error) return setNote((r && r.error) || 'The file could not be opened.');
      setDocText(r.text);
      setName(r.name);
      setDirty(false);
      return undefined;
    });
  }, [opened]);

  useEffect(() => {
    if (asking && nameBox.current) nameBox.current.select();
  }, [asking]);

  function saved(r) {
    if (!r || r.error) return setNote((r && r.error) || 'The file could not be saved.');
    setFile(r.path);
    setName(r.name);
    setDirty(false);
    setAsking(false);
    setNote(`Saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    desktop.filesChanged(r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '');
    return undefined;
  }
  function save() {
    if (file) harness.files.write(file, docText).then(saved);
    else setAsking(true);
  }
  function saveAs(as) {
    // A new document is saved onto the desktop; a renamed copy goes beside the original.
    const folder = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    harness.files.saveAs(folder, as, docText).then(saved);
  }

  function onClickOptionItem(item) {
    switch (item) {
      case 'Exit':
        onClose();
        break;
      case 'New':
        setDocText('');
        setFile('');
        setName('');
        setDirty(false);
        setNote('');
        break;
      case 'Open...':
        desktop.open('folder', { path: file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '' });
        break;
      case 'Save':
        save();
        break;
      case 'Save As...':
        setAsking(true);
        break;
      case 'Word Wrap':
        setWordWrap(!wordWrap);
        break;
      case 'Time/Date': {
        const date = new Date();
        setDocText(`${docText}${date.toLocaleTimeString()} ${date.toLocaleDateString()}`);
        setDirty(true);
        break;
      }
      default:
    }
  }
  function onTextAreaKeyDown(e) {
    if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      save();
      return;
    }
    // handle tabs in text area
    if (e.which === 9) {
      e.preventDefault();
      e.persist();
      var start = e.target.selectionStart;
      var end = e.target.selectionEnd;
      setDocText(`${docText.substring(0, start)}\t${docText.substring(end)}`);
      setDirty(true);

      // asynchronously update textarea selection to include tab
      // workaround due to https://github.com/facebook/react/issues/14174
      requestAnimationFrame(() => {
        e.target.selectionStart = start + 1;
        e.target.selectionEnd = start + 1;
      });
    }
  }

  return (
    <Div>
      <section className="np__toolbar">
        <WindowDropDowns items={dropDownData} onClickItem={onClickOptionItem} />
      </section>
      <StyledTextarea
        wordWrap={wordWrap}
        value={docText}
        onChange={e => {
          setDocText(e.target.value);
          setDirty(true);
        }}
        onKeyDown={onTextAreaKeyDown}
        spellCheck={false}
      />
      {asking && (
        <div className="np__saveas">
          <span>File name:</span>
          <input
            ref={nameBox}
            defaultValue={name || 'New Text Document.txt'}
            spellCheck={false}
            onKeyDown={e => {
              if (e.key === 'Enter') saveAs(e.target.value);
              if (e.key === 'Escape') setAsking(false);
            }}
          />
          <button onClick={() => saveAs(nameBox.current.value)}>Save</button>
          <button onClick={() => setAsking(false)}>Cancel</button>
        </div>
      )}
      <div className="np__status">
        <span>
          {name || 'Untitled'}
          {dirty ? ' *' : ''}
        </span>
        <span>{note || (file ? `Desktop\\${file.replace(/\//g, '\\')}` : 'Not saved yet. File, Save puts it on the desktop.')}</span>
      </div>
    </Div>
  );
}

const Div = styled.div`
  height: 100%;
  background: linear-gradient(to right, #edede5 0%, #ede8cd 100%);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  .np__toolbar {
    position: relative;
    height: 21px;
    flex-shrink: 0;
    border-bottom: 1px solid white;
  }
  .np__saveas,
  .np__status {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 6px;
    font-family: Tahoma, sans-serif;
    font-size: 11px;
    background: #ece9d8;
    border-top: 1px solid #fff;
    box-shadow: inset 0 1px #aca899;
  }
  .np__status {
    justify-content: space-between;
    color: #444;
    white-space: nowrap;
    overflow: hidden;
  }
  .np__saveas input {
    flex: 1;
    height: 19px;
    border: 1px solid #7f9db9;
    padding: 0 4px;
    font: inherit;
    user-select: text;
  }
  .np__saveas button {
    min-width: 64px;
    height: 21px;
    border: 1px solid #003c74;
    border-radius: 3px;
    background: linear-gradient(180deg, #fff, #ecebe5 86%, #d8d0c4);
    font: inherit;
  }
`;

const StyledTextarea = styled.textarea`
  flex: auto;
  outline: none;
  font-family: 'Lucida Console', monospace;
  font-size: 13px;
  line-height: 14px;
  resize: none;
  padding: 2px;
  ${props => (props.wordWrap ? '' : 'white-space: nowrap; overflow-x: scroll;')}
  overflow-y: scroll;
  border: 1px solid #96abff;
`;
