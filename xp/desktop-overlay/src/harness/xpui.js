// Windows XP (Luna) controls for the harness windows: buttons, fields, group boxes, list views, the blue task pane.
import styled, { keyframes } from 'styled-components';

export const Face = styled.div`
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #ece9d8;
  font-family: Tahoma, 'Noto Sans', sans-serif;
  font-size: 11px;
  color: #000;
  overflow: hidden;
  input,
  textarea,
  select,
  button {
    font-family: inherit;
    font-size: 11px;
  }
  input,
  textarea {
    user-select: text;
  }
`;

export const Button = styled.button`
  min-width: 73px;
  height: 23px;
  padding: 0 10px;
  border: 1px solid #003c74;
  border-radius: 3px;
  background: linear-gradient(180deg, #fff, #ecebe5 86%, #d8d0c4);
  color: #000;
  cursor: default;
  white-space: nowrap;
  &:hover:not(:disabled) {
    box-shadow: inset -1px 1px #fff0cf, inset 1px 2px #fdd889, inset -2px 2px #fbc761, inset 2px -2px #e5a01a;
  }
  &:active:not(:disabled) {
    background: linear-gradient(180deg, #cdcac3, #e3e3db 8%, #e5e5de 94%, #f2f2f1);
    box-shadow: none;
  }
  &:focus {
    outline: 1px dotted #000;
    outline-offset: -4px;
  }
  &:disabled {
    color: #aca899;
    border-color: #c9c7ba;
  }
`;

export const Input = styled.input`
  height: 21px;
  padding: 2px 4px;
  border: 1px solid #7f9db9;
  background: #fff;
  box-sizing: border-box;
  &:focus {
    outline: none;
    border-color: #316ac5;
  }
`;

export const TextArea = styled.textarea`
  padding: 3px 4px;
  border: 1px solid #7f9db9;
  background: #fff;
  resize: none;
  box-sizing: border-box;
  line-height: 1.35;
  &:focus {
    outline: none;
    border-color: #316ac5;
  }
`;

export const Select = styled.select`
  height: 21px;
  border: 1px solid #7f9db9;
  background: #fff;
  box-sizing: border-box;
  max-width: 100%;
`;

export const Group = styled.fieldset`
  border: 1px solid #d0d0bf;
  border-radius: 4px;
  padding: 6px 10px 9px;
  margin: 0;
  min-width: 0;
  legend {
    color: #0046d5;
    padding: 0 3px;
  }
`;

export const Row = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ gap }) => gap || 6}px;
  flex-wrap: ${({ wrap }) => (wrap ? 'wrap' : 'nowrap')};
  min-width: 0;
`;

export const Label = styled.label`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  input {
    margin: 0;
  }
`;

export const Hint = styled.div`
  color: #5a5a5a;
  line-height: 1.4;
`;

export const StatusBar = styled.footer`
  flex: 0 0 22px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 6px;
  border-top: 1px solid #fff;
  box-shadow: inset 0 1px #aca899;
  background: #ece9d8;
  white-space: nowrap;
  overflow: hidden;
  .cell {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .grow {
    flex: 1;
  }
  .sep {
    width: 1px;
    height: 14px;
    background: #aca899;
    box-shadow: 1px 0 #fff;
  }
`;

// Explorer's blue task pane.
export const Pane = styled.aside`
  flex: 0 0 ${({ width }) => width || 180}px;
  background: linear-gradient(to bottom, #748aff 0%, #4057d3 100%);
  padding: 10px;
  overflow-y: auto;
  box-sizing: border-box;
`;

export const Card = styled.section`
  margin-bottom: 12px;
  .card__head {
    height: 23px;
    line-height: 23px;
    padding: 0 10px;
    font-weight: 700;
    color: #0c327d;
    background: linear-gradient(to right, #fff 0%, #c6d3f7 100%);
    border-top-left-radius: 3px;
    border-top-right-radius: 3px;
  }
  .card__body {
    background: #d6dff7;
    border: 1px solid #fff;
    border-top: 0;
    padding: 8px 10px;
    color: #0c327d;
    line-height: 1.5;
  }
`;

export const PaneLink = styled.div`
  color: #0c327d;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 0;
  opacity: ${({ disabled }) => (disabled ? 0.5 : 1)};
  pointer-events: ${({ disabled }) => (disabled ? 'none' : 'auto')};
  font-weight: ${({ active }) => (active ? 700 : 400)};
  &:hover {
    color: #1c68ff;
    text-decoration: underline;
  }
`;

export const ListView = styled.div`
  border: 1px solid #7f9db9;
  background: #fff;
  overflow: auto;
  min-height: 0;
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  th {
    position: sticky;
    top: 0;
    height: 19px;
    padding: 0 6px;
    text-align: left;
    font-weight: 400;
    background: linear-gradient(180deg, #fff 0%, #ebeadb 85%, #d6d2c2 100%);
    border-right: 1px solid #d6d2c2;
    box-shadow: inset 0 -1px #cbc7b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  td {
    height: 18px;
    padding: 0 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  tr.sel td {
    background: #316ac5;
    color: #fff;
  }
  tbody tr {
    cursor: default;
  }
`;

export const Tabs = styled.div`
  display: flex;
  align-items: flex-end;
  padding-left: 3px;
  height: 22px;
  flex: 0 0 22px;
  .tab {
    height: 18px;
    line-height: 18px;
    padding: 0 9px;
    margin-right: 1px;
    border: 1px solid #919b9c;
    border-bottom: 0;
    border-radius: 3px 3px 0 0;
    background: linear-gradient(180deg, #fff, #f4f3ee);
    cursor: default;
    position: relative;
    top: 1px;
  }
  .tab.on {
    height: 20px;
    background: #fcfcfe;
    border-top: 2px solid #e68b2c;
    z-index: 1;
  }
`;

export const TabBody = styled.div`
  flex: 1;
  min-height: 0;
  border: 1px solid #919b9c;
  background: #fcfcfe;
  overflow: auto;
  position: relative;
`;

export const Prose = styled.div`
  padding: 8px 10px;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
  font-family: Tahoma, sans-serif;
  font-size: 12px;
  user-select: text;
  * {
    user-select: text;
  }
  .tool {
    color: #6b6b6b;
    font-family: 'Lucida Console', Consolas, monospace;
    font-size: 11px;
  }
  .muted {
    color: #7a7a7a;
  }
  .bad {
    color: #b00020;
  }
`;

const slide = keyframes`
  0% { transform: translateX(-40px); }
  100% { transform: translateX(220px); }
`;

// The XP "please wait" bar: three green blocks sliding across.
export const Marquee = styled.div`
  width: 220px;
  height: 14px;
  border: 1px solid #686868;
  border-radius: 3px;
  background: #fff;
  overflow: hidden;
  position: relative;
  &:before {
    content: '';
    position: absolute;
    top: 1px;
    bottom: 1px;
    width: 36px;
    background: repeating-linear-gradient(to right, #2ed12e 0 9px, #fff 9px 12px);
    animation: ${slide} 1.6s linear infinite;
  }
`;

export const Center = styled.div`
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  text-align: center;
  background: #ece9d8;
  line-height: 1.5;
  .msg {
    max-width: 440px;
    user-select: text;
  }
`;
