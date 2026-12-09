// The Windows XP right-click menu. One host sits on the desktop; anything calls desktop.menu(event, items).
import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import styled from 'styled-components';

import { desktop } from './bridge';

function List({ items, x, y, onPick, root }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [open, setOpen] = useState(-1);
  // Keep the menu on screen: flip left of the pointer or up from it when it would run off the edge.
  useLayoutEffect(() => {
    const r = ref.current.getBoundingClientRect();
    setPos({
      left: Math.max(2, x + r.width > window.innerWidth - 2 ? (root ? x - r.width : x - r.width - 2) : x),
      top: Math.max(2, y + r.height > window.innerHeight - 32 ? Math.max(2, window.innerHeight - 32 - r.height) : y),
    });
  }, [x, y, root]);
  return (
    <Box ref={ref} style={pos} onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      {items.map((it, i) =>
        it === '-' ? (
          <div className="sep" key={i} />
        ) : (
          <div
            key={i}
            className={`item ${it.disabled ? 'off' : ''} ${open === i ? 'on' : ''} ${it.bold ? 'bold' : ''}`}
            onMouseEnter={() => setOpen(i)}
            onClick={() => {
              if (it.disabled || it.items) return;
              onPick(it);
            }}
          >
            <span>{it.label}</span>
            {it.items && <span className="arrow" />}
            {it.items && open === i && !it.disabled && <Sub items={it.items} onPick={onPick} />}
          </div>
        ),
      )}
    </Box>
  );
}

// A submenu opens beside its parent row.
function Sub({ items, onPick }) {
  const anchor = useRef(null);
  const [at, setAt] = useState(null);
  useLayoutEffect(() => {
    const r = anchor.current.parentElement.getBoundingClientRect();
    setAt({ x: r.right - 3, y: r.top - 3 });
  }, []);
  return (
    <span ref={anchor}>
      {at && <List items={items} x={at.x} y={at.y} onPick={onPick} />}
    </span>
  );
}

export default function MenuHost() {
  const [menu, setMenu] = useState(null);
  useEffect(() => desktop.onMenu(m => setMenu(m.items && m.items.length ? m : null)), []);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const key = e => e.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);
  if (!menu) return null;
  return (
    <List
      root
      items={menu.items}
      x={menu.x}
      y={menu.y}
      onPick={it => {
        setMenu(null);
        if (it.onClick) it.onClick();
      }}
    />
  );
}

const Box = styled.div`
  position: fixed;
  z-index: 100000;
  min-width: 150px;
  padding: 2px;
  background: #fff;
  border: 1px solid #aca899;
  box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.4);
  font-family: Tahoma, sans-serif;
  font-size: 11px;
  color: #000;
  cursor: default;
  .item {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 19px;
    padding: 0 22px 0 18px;
    white-space: nowrap;
  }
  .item.on:not(.off) {
    background: #316ac5;
    color: #fff;
  }
  .item.off {
    color: #aca899;
  }
  .item.bold span:first-child {
    font-weight: 700;
  }
  .arrow {
    position: absolute;
    right: 6px;
    border: 4px solid transparent;
    border-left-color: currentColor;
    border-right-width: 0;
  }
  .sep {
    height: 1px;
    margin: 3px 2px;
    background: #aca899;
  }
`;
