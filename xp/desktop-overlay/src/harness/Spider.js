// Spider, the two-deck patience game: build runs from King down to Ace in one suit; a finished run leaves the
// table; clear all eight to win. Drag a card (and the run on top of it), or click it to send it to the best place.
import React, { useState, useRef, useCallback } from 'react';
import styled from 'styled-components';

const SUITS = { S: { mark: '♠', red: false }, H: { mark: '♥', red: true }, D: { mark: '♦', red: true }, C: { mark: '♣', red: false } };
const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SETS = { 1: ['S'], 2: ['S', 'H'], 4: ['S', 'H', 'D', 'C'] };

export function deal(suits, random = Math.random) {
  const deck = [];
  let id = 0;
  const kinds = SETS[suits] || SETS[1];
  for (let copy = 0; copy < 8 / kinds.length; copy += 1) for (const suit of kinds) for (let rank = 1; rank <= 13; rank += 1) deck.push({ id: (id += 1), suit, rank, up: false });
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const cols = [];
  for (let c = 0; c < 10; c += 1) {
    const pile = deck.splice(0, c < 4 ? 6 : 5);
    pile[pile.length - 1] = { ...pile[pile.length - 1], up: true };
    cols.push(pile);
  }
  const stock = [];
  while (deck.length) stock.push(deck.splice(0, 10));
  return { suits, cols, stock, done: [], moves: 0, history: [] };
}

/** The cards from `index` to the end can be picked up together: face up, one suit, each one lower than the last. */
export function movable(col, index) {
  if (index < 0 || index >= col.length || !col[index].up) return false;
  for (let i = index; i < col.length - 1; i += 1) {
    if (col[i + 1].suit !== col[i].suit || col[i + 1].rank !== col[i].rank - 1) return false;
  }
  return true;
}

export const canDrop = (card, dest) => dest.length === 0 || dest[dest.length - 1].rank === card.rank + 1;

/** Takes finished King-to-Ace runs off the table and turns up whatever card is left on top. */
function settle(cols, done) {
  const out = cols.map(c => c.slice());
  const finished = done.slice();
  for (const col of out) {
    if (col.length >= 13) {
      const start = col.length - 13;
      if (col[start].rank === 13 && movable(col, start)) finished.push(col.splice(start, 13)[0].suit);
    }
    if (col.length && !col[col.length - 1].up) col[col.length - 1] = { ...col[col.length - 1], up: true };
  }
  return { cols: out, done: finished };
}

const remember = g => [...g.history.slice(-200), { cols: g.cols, stock: g.stock, done: g.done, moves: g.moves }];

export function move(game, from, index, to) {
  if (from === to || !movable(game.cols[from], index) || !canDrop(game.cols[from][index], game.cols[to])) return game;
  const cols = game.cols.map(c => c.slice());
  cols[to].push(...cols[from].splice(index));
  return { ...game, ...settle(cols, game.done), moves: game.moves + 1, history: remember(game) };
}

/** One more card on every column. Not allowed while a column is empty (the rule of the game). */
export function dealRow(game) {
  if (!game.stock.length || game.cols.some(c => c.length === 0)) return game;
  const row = game.stock[game.stock.length - 1];
  const cols = game.cols.map((c, i) => [...c, { ...row[i], up: true }]);
  return { ...game, ...settle(cols, game.done), stock: game.stock.slice(0, -1), moves: game.moves + 1, history: remember(game) };
}

export function undo(game) {
  if (!game.history.length) return game;
  const last = game.history[game.history.length - 1];
  return { ...game, ...last, history: game.history.slice(0, -1) };
}

/** Where a clicked card would go: onto its own suit first, then any card one higher, then an empty column. */
export function bestMove(game, from, index) {
  if (!movable(game.cols[from], index)) return -1;
  const card = game.cols[from][index];
  const others = game.cols.map((c, i) => i).filter(i => i !== from);
  const fits = others.filter(i => game.cols[i].length && game.cols[i][game.cols[i].length - 1].rank === card.rank + 1);
  const same = fits.find(i => game.cols[i][game.cols[i].length - 1].suit === card.suit);
  if (same !== undefined) return same;
  if (fits.length) return fits[0];
  // Moving a whole column onto an empty one gets nowhere.
  const empty = others.find(i => game.cols[i].length === 0);
  return empty !== undefined && index > 0 ? empty : -1;
}

export const score = g => 500 - g.moves + 100 * g.done.length;

function Card({ card }) {
  if (!card.up) return <div className="face back" />;
  const s = SUITS[card.suit];
  return (
    <div className={`face ${s.red ? 'red' : ''}`}>
      <span className="corner">
        {RANKS[card.rank]}
        <i>{s.mark}</i>
      </span>
      <span className="pip">{s.mark}</span>
    </div>
  );
}

export default function Spider() {
  const [game, setGame] = useState(() => deal(1));
  const [note, setNote] = useState('');
  const drag = useRef(null);
  const won = game.done.length === 8;

  const act = useCallback(fn => {
    setNote('');
    setGame(fn);
  }, []);
  const onDeal = () => {
    if (!game.stock.length) return;
    if (game.cols.some(c => c.length === 0)) return setNote('Fill every empty column before dealing a new row.');
    return act(dealRow);
  };

  // Each card holds the cards on top of it, so dragging one drags the run.
  const stack = (col, c, i, step) => {
    if (i >= col.length) return null;
    const card = col[i];
    const can = movable(col, i);
    return (
      <div
        key={card.id}
        className={`card ${can ? 'can' : ''}`}
        style={{ top: i === 0 ? 0 : step(col[i - 1]) }}
        draggable={can}
        onDragStart={e => {
          e.stopPropagation();
          drag.current = { from: c, index: i };
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', 'card');
        }}
        onClick={e => {
          e.stopPropagation();
          const to = bestMove(game, c, i);
          if (to >= 0) act(g => move(g, c, i, to));
        }}
      >
        <Card card={card} />
        {stack(col, c, i + 1, step)}
      </div>
    );
  };

  return (
    <Table>
      <div className="bar">
        <button onClick={() => act(() => deal(1))}>New: 1 suit</button>
        <button onClick={() => act(() => deal(2))}>2 suits</button>
        <button onClick={() => act(() => deal(4))}>4 suits</button>
        <span className="gap" />
        <button onClick={() => act(undo)} disabled={!game.history.length}>
          Undo
        </button>
        <button onClick={onDeal} disabled={!game.stock.length}>
          Deal ({game.stock.length})
        </button>
      </div>
      <div className="cols">
        {game.cols.map((col, c) => {
          // Long columns close up so they stay inside the window.
          const room = 300;
          const up = col.filter(x => x.up).length;
          const down = col.length - up;
          const open = Math.max(10, Math.min(24, up > 1 ? (room - down * 7) / (up - 1) : 24));
          return (
            <div
              key={c}
              className="col"
              onDragOver={e => drag.current && e.preventDefault()}
              onDrop={e => {
                e.preventDefault();
                const d = drag.current;
                drag.current = null;
                if (d) act(g => move(g, d.from, d.index, c));
              }}
            >
              <div className="slot" />
              {stack(col, c, 0, under => (under.up ? open : 7))}
            </div>
          );
        })}
      </div>
      <div className="foot">
        <div className="done">
          {game.done.map((suit, i) => (
            <div key={i} className={`mini ${SUITS[suit].red ? 'red' : ''}`}>
              K<i>{SUITS[suit].mark}</i>
            </div>
          ))}
        </div>
        <div className="score">{won ? `You won! Score ${score(game)} in ${game.moves} moves.` : note || `Score: ${score(game)}   Moves: ${game.moves}   Runs: ${game.done.length} of 8`}</div>
        <div className="stock" title="Deal a new row" onClick={onDeal}>
          {game.stock.map((_, i) => (
            <div key={i} className="face back" style={{ right: i * 9 }} />
          ))}
        </div>
      </div>
    </Table>
  );
}

const Table = styled.div`
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: radial-gradient(ellipse at 50% 30%, #0e9a3a 0%, #067a2a 60%, #045a1e 100%);
  font-family: Tahoma, sans-serif;
  font-size: 11px;
  overflow: hidden;
  .bar {
    flex: 0 0 26px;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    background: #ece9d8;
    border-bottom: 1px solid #aca899;
  }
  .bar .gap {
    flex: 1;
  }
  .bar button {
    height: 20px;
    padding: 0 8px;
    border: 1px solid #003c74;
    border-radius: 3px;
    background: linear-gradient(180deg, #fff, #ecebe5 86%, #d8d0c4);
    font: inherit;
  }
  .bar button:disabled {
    color: #aca899;
    border-color: #c9c7ba;
  }
  .cols {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(10, 1fr);
    gap: 6px;
    padding: 10px 10px 0;
  }
  .col {
    position: relative;
    min-width: 0;
  }
  .slot {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    aspect-ratio: 5 / 7;
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 5px;
  }
  .card {
    position: absolute;
    left: 0;
    right: 0;
  }
  .col > .card {
    top: 0;
  }
  .card.can {
    cursor: pointer;
  }
  .face {
    aspect-ratio: 5 / 7;
    box-sizing: border-box;
    border: 1px solid #333;
    border-radius: 5px;
    background: #fff;
    color: #111;
    position: relative;
    box-shadow: 0 1px 1px rgba(0, 0, 0, 0.35);
    overflow: hidden;
  }
  .face.red {
    color: #c8102e;
  }
  .face.back {
    background: repeating-linear-gradient(45deg, #1d4fb8 0 4px, #2f66d6 4px 8px);
    border-color: #fff;
    box-shadow: inset 0 0 0 2px #1a3f94, 0 1px 1px rgba(0, 0, 0, 0.35);
  }
  .corner {
    position: absolute;
    left: 4px;
    top: 2px;
    font-size: 13px;
    font-weight: 700;
    line-height: 15px;
    white-space: nowrap;
  }
  .corner i,
  .mini i {
    font-style: normal;
    margin-left: 2px;
  }
  .pip {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 12%;
    text-align: center;
    font-size: 30px;
    line-height: 1;
  }
  .foot {
    flex: 0 0 74px;
    display: flex;
    align-items: flex-end;
    gap: 10px;
    padding: 0 10px 8px;
  }
  .done {
    display: flex;
    gap: 3px;
    min-width: 150px;
  }
  .mini {
    width: 30px;
    height: 40px;
    border: 1px solid #333;
    border-radius: 4px;
    background: #fff;
    font-weight: 700;
    font-size: 12px;
    padding: 2px 3px;
    box-sizing: border-box;
  }
  .mini.red {
    color: #c8102e;
  }
  .score {
    flex: 1;
    text-align: center;
    color: #fff;
    white-space: pre;
    padding: 6px 10px;
    background: rgba(0, 0, 0, 0.28);
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 3px;
  }
  .stock {
    position: relative;
    width: 110px;
    height: 64px;
    cursor: pointer;
  }
  .stock .face {
    position: absolute;
    bottom: 0;
    height: 64px;
    aspect-ratio: 5 / 7;
  }
`;
