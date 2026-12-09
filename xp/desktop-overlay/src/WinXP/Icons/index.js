import React, { useRef, useEffect } from 'react';
import styled from 'styled-components';

import { NameEdit } from 'harness/Files';

// Desktop icons: the programs, then the desktop's own files and folders. They fill columns top to bottom.
function Icons({
  icons,
  onMouseDown,
  onDoubleClick,
  onContextMenu,
  onContextMenuDesktop,
  onRename,
  onDropIcon,
  displayFocus,
  mouse,
  selecting,
  setSelectedIcons,
}) {
  const nodes = useRef(new Map());
  // While a selection box is being dragged, whatever it touches is selected. Positions are read as they are
  // now, since icons come and go and wrap into new columns.
  useEffect(() => {
    if (!selecting) return;
    const sx = Math.min(selecting.x, mouse.docX);
    const sy = Math.min(selecting.y, mouse.docY);
    const sw = Math.abs(selecting.x - mouse.docX);
    const sh = Math.abs(selecting.y - mouse.docY);
    const selectedIds = [];
    nodes.current.forEach((el, id) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      const x = r.left + window.scrollX;
      const y = r.top + window.scrollY;
      if (x - sx < sw && sx - x < r.width && y - sy < sh && sy - y < r.height) selectedIds.push(id);
    });
    setSelectedIcons(selectedIds);
  }, [setSelectedIcons, selecting, mouse.docX, mouse.docY]);
  return (
    <IconsContainer onContextMenu={e => e.target === e.currentTarget && onContextMenuDesktop && onContextMenuDesktop(e)}>
      {icons.map(icon => (
        <StyledIcon
          key={icon.id}
          {...icon}
          entry={icon}
          displayFocus={displayFocus}
          onMouseDown={onMouseDown}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
          onRename={onRename}
          onDropIcon={onDropIcon}
          hold={el => (el ? nodes.current.set(icon.id, el) : nodes.current.delete(icon.id))}
        />
      ))}
    </IconsContainer>
  );
}

const DRAG = 'application/x-hx-icon';

function Icon({ title, onMouseDown, onDoubleClick, onContextMenu, onRename, onDropIcon, icon, className, id, component, entry, renaming, hold }) {
  function _onMouseDown(e) {
    if (e.button === 0 || e.button === 2) onMouseDown(id);
  }
  function _onDoubleClick() {
    if (!renaming) onDoubleClick(component, entry);
  }
  // Any icon can be dragged. The Recycle Bin and folders take what is dropped on them.
  const takes = id === 'xp:recycle' || (entry.file && entry.file.kind === 'folder');
  const drop = takes
    ? {
        onDragOver: e => {
          if ([...e.dataTransfer.types].includes(DRAG)) e.preventDefault();
        },
        onDrop: e => {
          e.preventDefault();
          if (onDropIcon) onDropIcon(e.dataTransfer.getData(DRAG), entry);
        },
      }
    : {};
  return (
    <div
      className={className}
      onMouseDown={_onMouseDown}
      onDoubleClick={_onDoubleClick}
      onContextMenu={e => onContextMenu && onContextMenu(e, entry)}
      draggable={!renaming && !entry.fixed}
      onDragStart={e => {
        e.dataTransfer.setData(DRAG, String(id));
        e.dataTransfer.effectAllowed = 'move';
      }}
      {...drop}
      ref={hold}
    >
      <div className={`${className}__img__container`}>
        <img src={icon} alt={title} className={`${className}__img`} draggable={false} />
      </div>
      <div className={`${className}__text__container`}>
        {renaming ? <NameEdit value={title} dark onDone={name => onRename && onRename(entry, name)} /> : <div className={`${className}__text`}>{title}</div>}
      </div>
    </div>
  );
}

const IconsContainer = styled.div`
  position: absolute;
  top: 24px;
  left: 24px;
  bottom: 44px;
  display: flex;
  flex-direction: column;
  flex-wrap: wrap;
  align-content: flex-start;
  column-gap: 18px;
`;

const StyledIcon = styled(Icon)`
  width: 74px;
  margin-bottom: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  &__text__container {
    width: 100%;
    font-size: 11px;
    line-height: 13px;
    color: white;
    text-shadow: 1px 1px 1px black, 0 0 2px rgba(0, 0, 0, 0.8);
    margin-top: 5px;
    display: flex;
    justify-content: center;

    &:before {
      content: '';
      display: block;
      flex-grow: 1;
    }
    &:after {
      content: '';
      display: block;
      flex-grow: 1;
    }
  }
  &__text {
    padding: 0 3px 2px;
    background-color: ${({ isFocus, displayFocus }) =>
      isFocus && displayFocus ? '#0b61ff' : 'transparent'};
    text-align: center;
    flex-shrink: 1;
    word-break: break-word;
    max-height: 41px;
    overflow: hidden;
  }
  &__img__container {
    width: 32px;
    height: 32px;
    filter: ${({ isFocus, displayFocus }) =>
      isFocus && displayFocus ? 'drop-shadow(0 0 blue)' : ''};
  }
  &__img {
    width: 32px;
    height: 32px;
    object-fit: contain;
    opacity: ${({ isFocus, displayFocus }) =>
      isFocus && displayFocus ? 0.5 : 1};
  }
`;

export default Icons;
