import React, { useReducer, useRef, useCallback, useEffect, useState } from 'react';
import styled, { keyframes } from 'styled-components';
import useMouse from 'react-use/lib/useMouse';

import {
  ADD_APP,
  DEL_APP,
  FOCUS_APP,
  MINIMIZE_APP,
  TOGGLE_MAXIMIZE_APP,
  FOCUS_ICON,
  SELECT_ICONS,
  FOCUS_DESKTOP,
  START_SELECT,
  END_SELECT,
  POWER_OFF,
  CANCEL_POWER_OFF,
} from './constants/actions';
import { FOCUSING, POWER_STATE } from './constants';
import { defaultIconState, defaultAppState, appSettings, catalog, shownKeys, iconsFor, binIcons } from './apps';
import Modal from './Modal';
import Footer from './Footer';
import Windows from './Windows';
import Icons from './Icons';
import { DashedBox } from 'components';
import { harnessSettings, settingForTitle } from 'harness';
import { harness, desktop } from 'harness/bridge';
import MenuHost from 'harness/Menu';
import { iconForEntry, openEntry, entryMenu, folderMenu, renameEntry } from 'harness/Files';
import { binChanged } from 'harness/Bin';

const initState = {
  apps: defaultAppState,
  nextAppID: defaultAppState.length,
  nextZIndex: defaultAppState.length,
  focusing: FOCUSING.WINDOW,
  icons: defaultIconState,
  selecting: false,
  powerState: POWER_STATE.START,
};
const reducer = (state, action = { type: '' }) => {
  switch (action.type) {
    case ADD_APP:
      const app = state.apps.find(
        _app => _app.component === action.payload.component,
      );
      if (action.payload.multiInstance || !app) {
        return {
          ...state,
          apps: [
            ...state.apps,
            {
              ...action.payload,
              id: state.nextAppID,
              zIndex: state.nextZIndex,
            },
          ],
          nextAppID: state.nextAppID + 1,
          nextZIndex: state.nextZIndex + 1,
          focusing: FOCUSING.WINDOW,
        };
      }
      const apps = state.apps.map(app =>
        app.component === action.payload.component
          ? { ...app, zIndex: state.nextZIndex, minimized: false, injectProps: action.payload.injectProps || app.injectProps }
          : app,
      );
      return {
        ...state,
        apps,
        nextZIndex: state.nextZIndex + 1,
        focusing: FOCUSING.WINDOW,
      };
    case DEL_APP:
      if (state.focusing !== FOCUSING.WINDOW) return state;
      return {
        ...state,
        apps: state.apps.filter(app => app.id !== action.payload),
        focusing:
          state.apps.length > 1
            ? FOCUSING.WINDOW
            : state.icons.find(icon => icon.isFocus)
            ? FOCUSING.ICON
            : FOCUSING.DESKTOP,
      };
    case FOCUS_APP: {
      const apps = state.apps.map(app =>
        app.id === action.payload
          ? { ...app, zIndex: state.nextZIndex, minimized: false }
          : app,
      );
      return {
        ...state,
        apps,
        nextZIndex: state.nextZIndex + 1,
        focusing: FOCUSING.WINDOW,
      };
    }
    case MINIMIZE_APP: {
      if (state.focusing !== FOCUSING.WINDOW) return state;
      const apps = state.apps.map(app =>
        app.id === action.payload ? { ...app, minimized: true } : app,
      );
      return {
        ...state,
        apps,
        focusing: FOCUSING.WINDOW,
      };
    }
    case TOGGLE_MAXIMIZE_APP: {
      if (state.focusing !== FOCUSING.WINDOW) return state;
      const apps = state.apps.map(app =>
        app.id === action.payload ? { ...app, maximized: !app.maximized } : app,
      );
      return {
        ...state,
        apps,
        focusing: FOCUSING.WINDOW,
      };
    }
    case FOCUS_ICON: {
      const icons = state.icons.map(icon => ({
        ...icon,
        isFocus: icon.id === action.payload,
      }));
      return {
        ...state,
        focusing: FOCUSING.ICON,
        icons,
      };
    }
    case SELECT_ICONS: {
      const icons = state.icons.map(icon => ({
        ...icon,
        isFocus: action.payload.includes(icon.id),
      }));
      return {
        ...state,
        icons,
        focusing: FOCUSING.ICON,
      };
    }
    case FOCUS_DESKTOP:
      return {
        ...state,
        focusing: FOCUSING.DESKTOP,
        icons: state.icons.map(icon => ({
          ...icon,
          isFocus: false,
        })),
      };
    case START_SELECT:
      return {
        ...state,
        focusing: FOCUSING.DESKTOP,
        icons: state.icons.map(icon => ({
          ...icon,
          isFocus: false,
        })),
        selecting: action.payload,
      };
    case END_SELECT:
      return {
        ...state,
        selecting: null,
      };
    case 'SET_FILES': {
      // The desktop's own files and folders come after the program icons.
      const { entries, rename } = action.payload;
      const was = new Map(state.icons.filter(icon => icon.file).map(icon => [icon.id, icon]));
      const fileIcons = entries.map(e => ({
        id: `f:${e.path}`,
        icon: iconForEntry(e),
        title: e.name,
        file: e,
        isFocus: rename ? rename === e.path : !!(was.get(`f:${e.path}`) || {}).isFocus,
        renaming: rename === e.path,
      }));
      return {
        ...state,
        icons: [...state.icons.filter(icon => !icon.file).map(icon => (rename ? { ...icon, isFocus: false } : icon)), ...fileIcons],
        focusing: rename ? FOCUSING.ICON : state.focusing,
      };
    }
    case 'SET_PROGRAMS': {
      // Which programs are on the desktop changed; the files after them stay as they are.
      const was = new Map(state.icons.map(icon => [icon.id, icon]));
      return {
        ...state,
        icons: [...action.payload.map(icon => ({ ...icon, isFocus: !!(was.get(icon.id) || {}).isFocus })), ...state.icons.filter(icon => icon.file)],
      };
    }
    case 'RENAME_ICON':
      return { ...state, icons: state.icons.map(icon => ({ ...icon, renaming: icon.id === action.payload })) };
    case POWER_OFF:
      return {
        ...state,
        powerState: action.payload,
      };
    case CANCEL_POWER_OFF:
      return {
        ...state,
        powerState: POWER_STATE.START,
      };
    default:
      return state;
  }
};
function WinXP() {
  const [state, dispatch] = useReducer(reducer, initState);
  const layoutRef = useRef({ removed: [], added: [], binned: [] });
  const [binned, setBinned] = useState(0); // program icons in the Recycle Bin
  const [binFiles, setBinFiles] = useState(0); // files and folders in it
  const ref = useRef(null);
  const mouse = useMouse(ref);
  const focusedAppId = getFocusedAppId();
  const onFocusApp = useCallback(id => {
    dispatch({ type: FOCUS_APP, payload: id });
  }, []);
  const onMaximizeWindow = useCallback(
    id => {
      if (focusedAppId === id) {
        dispatch({ type: TOGGLE_MAXIMIZE_APP, payload: id });
      }
    },
    [focusedAppId],
  );
  const onMinimizeWindow = useCallback(
    id => {
      if (focusedAppId === id) {
        dispatch({ type: MINIMIZE_APP, payload: id });
      }
    },
    [focusedAppId],
  );
  const onCloseApp = useCallback(
    id => {
      if (focusedAppId === id) {
        dispatch({ type: DEL_APP, payload: id });
      }
    },
    [focusedAppId],
  );
  function onMouseDownFooterApp(id) {
    if (focusedAppId === id) {
      dispatch({ type: MINIMIZE_APP, payload: id });
    } else {
      dispatch({ type: FOCUS_APP, payload: id });
    }
  }
  function onMouseDownIcon(id) {
    dispatch({ type: FOCUS_ICON, payload: id });
  }
  function onDoubleClickIcon(component, icon) {
    if (icon && icon.file) return openEntry(icon.file);
    const appSetting = [...Object.values(harnessSettings), ...Object.values(appSettings)].find(
      setting => setting.component === component,
    );
    dispatch({ type: ADD_APP, payload: appSetting });
  }
  function getFocusedAppId() {
    if (state.focusing !== FOCUSING.WINDOW) return -1;
    const focusedApp = [...state.apps]
      .sort((a, b) => b.zIndex - a.zIndex)
      .find(app => !app.minimized);
    return focusedApp ? focusedApp.id : -1;
  }
  function onMouseDownFooter() {
    dispatch({ type: FOCUS_DESKTOP });
  }
  function onClickMenuItem(o) {
    const alias = { 'Control Panel': 'models', 'Run...': 'task', 'Help and Support': 'clippy' }[o];
    const mine = settingForTitle(o) || (alias && harnessSettings[alias]);
    if (mine) dispatch({ type: ADD_APP, payload: mine });
    else if (o === 'My Documents') desktop.open('folder', { path: '' });
    else if (o === 'Spider Solitaire')
      dispatch({ type: ADD_APP, payload: appSettings['Spider Solitaire'] });
    else if (o === 'Minesweeper')
      dispatch({ type: ADD_APP, payload: appSettings.Minesweeper });
    else if (o === 'My Computer')
      dispatch({ type: ADD_APP, payload: appSettings['My Computer'] });
    else if (o === 'Notepad')
      dispatch({ type: ADD_APP, payload: appSettings.Notepad });
    else if (o === 'Log Off')
      dispatch({ type: POWER_OFF, payload: POWER_STATE.LOG_OFF });
    else if (o === 'Turn Off Computer')
      dispatch({ type: POWER_OFF, payload: POWER_STATE.TURN_OFF });
    else
      dispatch({
        type: ADD_APP,
        payload: {
          ...appSettings.Error,
          injectProps: { message: 'C:\\\nApplication not found' },
        },
      });
  }
  useEffect(() => {
    // Any window can open another one: desktop.open('task') or desktop.open('folder', { path }).
    const open = (appId, props) => {
      const titled = (setting, title) => ({ ...setting, header: { ...setting.header, title }, injectProps: props });
      if (appId === 'notepad') return dispatch({ type: ADD_APP, payload: titled(appSettings.Notepad, `${(props && props.name) || 'Untitled'} - Notepad`) });
      if (appId === 'folder') return dispatch({ type: ADD_APP, payload: titled(appSettings.Folder, props && props.path ? props.path.split('/').pop() : 'Desktop') });
      if (appId === 'error') return dispatch({ type: ADD_APP, payload: { ...appSettings.Error, injectProps: props } });
      if (appId === 'session') return dispatch({ type: ADD_APP, payload: titled(appSettings.Session, (props && props.name) || 'Session') });
      if (appId === 'ask') return dispatch({ type: ADD_APP, payload: titled(appSettings.Ask, (props && props.title) || 'Harness XP') });
      const classic = { computer: 'My Computer', recycle: 'Recycle Bin', spider: 'Spider Solitaire' }[appId];
      const setting = classic ? appSettings[classic] : harnessSettings[appId];
      if (setting) dispatch({ type: ADD_APP, payload: { ...setting, injectProps: props } });
      return undefined;
    };
    // The desktop shows what is in its folder on disk, and shows it again whenever something there changes.
    // Which program icons are on the desktop is saved; windows are told whenever it changes.
    const applyLayout = layout => {
      layoutRef.current = layout;
      const keys = shownKeys(layout);
      dispatch({ type: 'SET_PROGRAMS', payload: iconsFor(keys) });
      setBinned(layout.binned.length);
      desktop.layoutChanged({ shown: keys, binned: layout.binned, catalog: catalog.map(p => ({ key: p.key, title: p.title, icon: p.icon, fixed: !!p.fixed })) });
    };
    const saveLayout = next => harness.layout.set(next).then(applyLayout);
    harness.layout.get().then(applyLayout);
    const offProgram = desktop.onProgram((action, key) => {
      const l = layoutRef.current;
      const without = (list, k) => list.filter(x => x !== k);
      if (action === 'forget-all') return saveLayout({ ...l, binned: [] });
      const p = catalog.find(x => x.key === key);
      if (!p || p.fixed) return undefined;
      // Removing an icon sends it to the Recycle Bin; the program itself is untouched.
      if (action === 'remove') return saveLayout({ removed: p.on ? [...without(l.removed, key), key] : l.removed, added: without(l.added, key), binned: [...without(l.binned, key), key] });
      if (action === 'add' || action === 'restore') return saveLayout({ removed: without(l.removed, key), added: p.on ? l.added : [...without(l.added, key), key], binned: without(l.binned, key) });
      if (action === 'forget') return saveLayout({ ...l, binned: without(l.binned, key) });
      return undefined;
    });
    const refreshBin = () => harness.bin.list().then(list => setBinFiles(Array.isArray(list) ? list.length : 0));
    const loadFiles = (folder, hint) => {
      refreshBin();
      if (folder) return;
      harness.files.list('').then(r => r && r.entries && dispatch({ type: 'SET_FILES', payload: { entries: r.entries, rename: hint && hint.rename } }));
    };
    loadFiles('');
    const offFiles = desktop.onFilesChanged(loadFiles);
    const offOpen = desktop.onOpen(open);
    return () => {
      offOpen();
      offFiles();
      offProgram();
    };
  }, []);
  const binHasThings = binned + binFiles > 0;
  function onContextMenuDesktop(e) {
    const shown = shownKeys(layoutRef.current);
    const hidden = catalog.filter(p => !shown.includes(p.key));
    const items = folderMenu('');
    items.splice(3, 0, { label: 'Add to Desktop', disabled: !hidden.length, items: hidden.map(p => ({ label: p.title, onClick: () => desktop.program('add', p.key) })) });
    desktop.menu(e, items);
  }
  function emptyBin() {
    desktop.ask({
      title: 'Confirm Multiple File Delete',
      message: 'Are you sure you want to delete everything in the Recycle Bin for good? Files cannot be brought back. Programs are not uninstalled; only their icons leave the bin.',
      ok: 'Delete',
      onOk: () => {
        desktop.program('forget-all');
        harness.bin.empty().then(binChanged);
      },
    });
  }
  // An icon dropped on the Recycle Bin is deleted; a file dropped on a folder moves into it.
  function onDropIcon(id, target) {
    const dragged = state.icons.find(icon => String(icon.id) === String(id));
    if (!dragged || dragged.id === target.id) return;
    const failed = r => r && r.error && desktop.open('error', { message: r.error });
    if (target.id === 'xp:recycle') {
      if (dragged.file)
        harness.files.remove(dragged.file.path).then(r => {
          failed(r);
          desktop.filesChanged('');
        });
      else desktop.program('remove', dragged.id);
    } else if (target.file && target.file.kind === 'folder' && dragged.file) {
      harness.files.move(dragged.file.path, target.file.path).then(r => {
        failed(r);
        desktop.filesChanged('');
        desktop.filesChanged(target.file.path);
      });
    }
  }
  function onContextMenuIcon(e, icon) {
    dispatch({ type: FOCUS_ICON, payload: icon.id });
    if (icon.file) desktop.menu(e, entryMenu(icon.file, () => dispatch({ type: 'RENAME_ICON', payload: icon.id })));
    else if (icon.id === 'xp:recycle')
      desktop.menu(e, [{ label: 'Open', bold: true, onClick: () => onDoubleClickIcon(icon.component, icon) }, '-', { label: 'Empty Recycle Bin', disabled: !binHasThings, onClick: emptyBin }]);
    else
      desktop.menu(e, [{ label: 'Open', bold: true, onClick: () => onDoubleClickIcon(icon.component, icon) }, '-', { label: 'Delete', onClick: () => desktop.program('remove', icon.id) }]);
  }
  function onRenameIcon(icon, name) {
    dispatch({ type: 'RENAME_ICON', payload: null });
    if (name && icon.file) renameEntry(icon.file, name);
  }
  function onMouseDownDesktop(e) {
    if (e.button !== 0) return;
    if (e.target === e.currentTarget)
      dispatch({
        type: START_SELECT,
        payload: { x: mouse.docX, y: mouse.docY },
      });
  }
  function onMouseUpDesktop(e) {
    dispatch({ type: END_SELECT });
  }
  const onIconsSelected = useCallback(
    iconIds => {
      dispatch({ type: SELECT_ICONS, payload: iconIds });
    },
    [dispatch],
  );
  function onClickModalButton(text) {
    dispatch({ type: CANCEL_POWER_OFF });
    dispatch({
      type: ADD_APP,
      payload: appSettings.Error,
    });
  }
  function onModalClose() {
    dispatch({ type: CANCEL_POWER_OFF });
  }
  return (
    <Container
      ref={ref}
      onMouseUp={onMouseUpDesktop}
      onMouseDown={onMouseDownDesktop}
      onContextMenu={e => (e.target === e.currentTarget ? onContextMenuDesktop(e) : e.preventDefault())}
      state={state.powerState}
    >
      <Icons
        icons={state.icons.map(icon => (icon.id === 'xp:recycle' ? { ...icon, icon: binHasThings ? binIcons.full : binIcons.empty } : icon))}
        onDropIcon={onDropIcon}
        onMouseDown={onMouseDownIcon}
        onDoubleClick={onDoubleClickIcon}
        onContextMenu={onContextMenuIcon}
        onContextMenuDesktop={onContextMenuDesktop}
        onRename={onRenameIcon}
        displayFocus={state.focusing === FOCUSING.ICON}
        appSettings={appSettings}
        mouse={mouse}
        selecting={state.selecting}
        setSelectedIcons={onIconsSelected}
      />
      <DashedBox startPos={state.selecting} mouse={mouse} />
      <MenuHost />
      <Windows
        apps={state.apps}
        onMouseDown={onFocusApp}
        onClose={onCloseApp}
        onMinimize={onMinimizeWindow}
        onMaximize={onMaximizeWindow}
        focusedAppId={focusedAppId}
      />
      <Footer
        apps={state.apps}
        onMouseDownApp={onMouseDownFooterApp}
        focusedAppId={focusedAppId}
        onMouseDown={onMouseDownFooter}
        onClickMenuItem={onClickMenuItem}
      />
      {state.powerState !== POWER_STATE.START && (
        <Modal
          onClose={onModalClose}
          onClickButton={onClickModalButton}
          mode={state.powerState}
        />
      )}
    </Container>
  );
}

const powerOffAnimation = keyframes`
  0% {
    filter: brightness(1) grayscale(0);
  }
  30% {
    filter: brightness(1) grayscale(0);
  }
  100% {
    filter: brightness(0.6) grayscale(1);
  }
`;
const animation = {
  [POWER_STATE.START]: '',
  [POWER_STATE.TURN_OFF]: powerOffAnimation,
  [POWER_STATE.LOG_OFF]: powerOffAnimation,
};

// A plain blue desktop, unless a picture of your own sits at data/wallpaper.jpg (or .png).
const wallpaper = harness.wallpaper || '';

const Container = styled.div`
  font-family: Tahoma, 'Noto Sans', sans-serif;
  height: 100%;
  overflow: hidden;
  position: relative;
  background: ${wallpaper ? `url("${wallpaper}") no-repeat center center fixed` : 'linear-gradient(180deg, #2c5f9e 0%, #3a6ea5 45%, #4a80b6 100%)'};
  background-size: cover;
  animation: ${({ state }) => animation[state]} 5s forwards;
  *:not(input):not(textarea) {
    user-select: none;
  }
`;

export default WinXP;
