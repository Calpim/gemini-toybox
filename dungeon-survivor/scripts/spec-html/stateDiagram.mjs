function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderDiagramText(text) {
  const escaped = escapeHtml(text);
  let tokenPrefix = '@@SD_CODE_';
  while (escaped.includes(tokenPrefix)) {
    tokenPrefix += '_';
  }
  const codeTokens = [];
  const withPlaceholders = escaped.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="inline-code">${code}</code>`);
    return `${tokenPrefix}${idx}@@`;
  });
  const withBold = withPlaceholders.replace(/\*\*((?:(?!\*\*)[^\n])+?)\*\*/g, '<strong>$1</strong>');
  return withBold.replaceAll(new RegExp(`${tokenPrefix}(\\d+)@@`, 'g'), (_, idx) => codeTokens[Number(idx)]);
}

const EDGE_LINE_RE = /^(\[\*\]|[A-Za-z0-9_]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_]+)(?:\s*:\s*(.*))?$/;
const HEADER_RE = /^stateDiagram(?:-v2)?$/i;
const DIRECTION_RE = /^direction\s+(?:LR|RL|TB|TD|BT)$/i;

function parseRawLines(mermaidSrc) {
  const rawLines = String(mermaidSrc || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('%%'));

  if (rawLines.length === 0 || !HEADER_RE.test(rawLines[0])) {
    return { ok: false, reason: 'not-state-diagram', edges: [], nodes: [] };
  }

  const edges = [];
  const nodes = [];
  const seenNodes = new Set();

  const registerNode = (id) => {
    if (id && id !== '[*]' && !seenNodes.has(id)) {
      seenNodes.add(id);
      nodes.push(id);
    }
  };

  for (const line of rawLines.slice(1)) {
    if (DIRECTION_RE.test(line)) continue;
    const match = line.match(EDGE_LINE_RE);
    if (!match) {
      return { ok: false, reason: 'unsupported-syntax', edges: [], nodes: [] };
    }
    const from = match[1];
    const to = match[2];
    const label = (match[3] || '').trim();
    registerNode(from);
    registerNode(to);
    edges.push({ from, to, label });
  }

  return { ok: true, reason: null, edges, nodes };
}

function findHubNodeId(nodes, edges) {
  const degree = new Map(nodes.map((id) => [id, 0]));
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (degree.has(edge.from)) degree.set(edge.from, degree.get(edge.from) + 1);
    if (degree.has(edge.to)) degree.set(edge.to, degree.get(edge.to) + 1);
  }
  let hubId = nodes[0] || '';
  let best = -1;
  for (const id of nodes) {
    const deg = degree.get(id) ?? 0;
    if (deg > best) {
      best = deg;
      hubId = id;
    }
  }
  return hubId;
}

function traceStartChain(edges, hubId) {
  const startChain = [];
  const coveredIndexes = new Set();
  const visited = new Set(['[*]']);
  let current = '[*]';

  while (current !== hubId) {
    const outgoing = [];
    for (let i = 0; i < edges.length; i += 1) {
      const edge = edges[i];
      if (edge.from === current && edge.to !== current) {
        outgoing.push({ edge, index: i });
      }
    }
    if (outgoing.length !== 1) return null;
    const { edge, index } = outgoing[0];
    if (edge.to === '[*]' || visited.has(edge.to)) return null;
    visited.add(edge.to);
    startChain.push(edge);
    coveredIndexes.add(index);
    current = edge.to;
  }

  return { startChain, coveredIndexes };
}

export function parseStateDiagram(mermaidSrc) {
  const parsed = parseRawLines(mermaidSrc);
  if (!parsed.ok) {
    return { supported: false, reason: parsed.reason, nodes: [], edges: [] };
  }

  const { edges, nodes } = parsed;
  if (edges.length === 0 || nodes.length === 0) {
    return { supported: false, reason: 'empty-diagram', nodes, edges };
  }

  const hubId = findHubNodeId(nodes, edges);
  const chainResult = traceStartChain(edges, hubId);
  if (!chainResult) {
    return { supported: false, reason: 'non-hub-topology', nodes, edges };
  }

  const { startChain, coveredIndexes } = chainResult;
  const entryNodes = new Set(startChain.map((e) => e.to).filter((id) => id !== hubId));

  const selfLoops = [];
  edges.forEach((edge, idx) => {
    if (edge.from === hubId && edge.to === hubId) {
      selfLoops.push(edge);
      coveredIndexes.add(idx);
    }
  });

  const branches = [];
  for (const nodeId of nodes) {
    if (nodeId === hubId || entryNodes.has(nodeId)) continue;
    const fromHub = [];
    const toHub = [];
    edges.forEach((edge, idx) => {
      if (coveredIndexes.has(idx)) return;
      if (edge.from === hubId && edge.to === nodeId) {
        fromHub.push(edge);
        coveredIndexes.add(idx);
      } else if (edge.from === nodeId && edge.to === hubId) {
        toHub.push(edge);
        coveredIndexes.add(idx);
      }
    });
    if (fromHub.length > 0 || toHub.length > 0) {
      branches.push({ id: nodeId, fromHub, toHub });
    }
  }

  if (coveredIndexes.size !== edges.length || branches.length === 0) {
    return { supported: false, reason: 'non-hub-topology', nodes, edges };
  }

  return {
    supported: true,
    nodes,
    edges,
    startChain,
    hubId,
    selfLoops,
    branches,
  };
}

function classifyBranchRole(branch) {
  const idLower = branch.id.toLowerCase();
  const outLabels = branch.fromHub.map((e) => e.label).join(' ');
  const backLabels = branch.toHub.map((e) => e.label).join(' ');

  if (/(?:gameover|dead|end)/.test(idLower) || /hp\s*<=\s*0/i.test(outLabels)) {
    return 'danger';
  }
  if (/(?:choice|modal)/.test(idLower) || /キャンセル不可/.test(backLabels)) {
    return 'accent-amber';
  }
  return 'accent-purple';
}

function renderHorizontalArrowSvg() {
  return `<svg class="sd-arrow-h" viewBox="0 0 28 14" width="28" height="14" aria-hidden="true">
    <line x1="2" y1="7" x2="21" y2="7" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    <polyline points="17,3 23,7 17,11" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
  </svg>`;
}

function renderBranchBidirectionalArrowSvg(hasOut, hasBack) {
  const label = hasOut && hasBack ? '↓ ↑' : hasOut ? '↓' : '↑';
  return `<div class="sd-branch-arrow" aria-hidden="true"><span>${label}</span></div>`;
}

function renderTopFlow(parsed) {
  const chainHtml = parsed.startChain
    .map((step) => {
      const isHub = step.to === parsed.hubId;
      const nodeCls = isHub ? 'sd-node sd-node-hub' : 'sd-node sd-node-entry';
      const badgeHtml = isHub ? '<span class="sd-node-badge">中心状態</span>' : '';
      return `<div class="sd-chain-step">
          ${renderHorizontalArrowSvg()}
          <span class="sd-edge-pill">${renderDiagramText(step.label)}</span>
          ${renderHorizontalArrowSvg()}
        </div>
        <button type="button" class="${nodeCls}" data-state-node="${escapeHtml(step.to)}" aria-pressed="false">
          <span class="sd-node-name">${escapeHtml(step.to)}</span>
          ${badgeHtml}
        </button>`;
    })
    .join('');

  const selfLoopHtml =
    parsed.selfLoops.length > 0
      ? `<div class="sd-self-loop-card">
          <div class="sd-self-loop-head">
            <span class="sd-loop-icon" aria-hidden="true">↻</span>
            <span class="sd-loop-title">自己ループ (${escapeHtml(parsed.hubId)} → ${escapeHtml(parsed.hubId)})</span>
          </div>
          ${parsed.selfLoops.map((loop) => `<div class="sd-self-loop-label">${renderDiagramText(loop.label)}</div>`).join('')}
        </div>`
      : '';

  return `<div class="sd-top-flow">
    <div class="sd-flow-track">
      <span class="sd-start-dot" title="初期状態 [*]" aria-label="初期状態"></span>
      ${chainHtml}
    </div>
    ${selfLoopHtml}
  </div>`;
}

function renderBranchesGrid(parsed) {
  const colsHtml = parsed.branches
    .map((branch) => {
      const role = classifyBranchRole(branch);
      const outCards = branch.fromHub
        .map(
          (edge) => `<div class="sd-edge-card sd-edge-out">
            <div class="sd-edge-dir">↓ ${escapeHtml(parsed.hubId)} → ${escapeHtml(branch.id)}</div>
            <div class="sd-edge-text">${renderDiagramText(edge.label)}</div>
          </div>`,
        )
        .join('');
      const backCards = branch.toHub
        .map(
          (edge) => `<div class="sd-edge-card sd-edge-back">
            <div class="sd-edge-dir">↑ ${escapeHtml(branch.id)} → ${escapeHtml(parsed.hubId)}</div>
            <div class="sd-edge-text">${renderDiagramText(edge.label)}</div>
          </div>`,
        )
        .join('');
      const arrowHtml = renderBranchBidirectionalArrowSvg(branch.fromHub.length > 0, branch.toHub.length > 0);
      return `<div class="sd-branch-col" data-branch-role="${role}">
        <div class="sd-branch-stem" aria-hidden="true"></div>
        <div class="sd-edge-stack">
          ${outCards}
          ${backCards}
        </div>
        ${arrowHtml}
        <button type="button" class="sd-node sd-node-${role}" data-state-node="${escapeHtml(branch.id)}" aria-pressed="false">
          <span class="sd-node-name">${escapeHtml(branch.id)}</span>
        </button>
      </div>`;
    })
    .join('');

  return `<div class="sd-branch-connector" aria-hidden="true">
      <div class="sd-trunk-line"></div>
      <div class="sd-bus-line"></div>
    </div>
    <div class="sd-branches" style="--sd-branch-count:${parsed.branches.length}">
      ${colsHtml}
    </div>`;
}

function renderFooter(transitionItems) {
  const undefinedItems = (transitionItems || []).filter((item) => item?.isUndefined);
  const undefHtml =
    undefinedItems.length > 0
      ? `<div class="sd-undef-summary">
          <span>未定義の状態遷移あり:</span>
          ${undefinedItems
            .map((it) => `<a class="id-anchor" href="#${escapeHtml(it.id)}">${escapeHtml(it.id)} ↗</a>`)
            .join('')}
        </div>`
      : '';

  return `<div class="sd-footer">
    <div class="sd-footer-actions">
      <span class="sd-hint">状態ノードをクリックすると下の状態遷移一覧で関連行をハイライトします</span>
      <button type="button" class="mini-btn sd-clear-btn hidden" id="clearStateFilterBtn">ハイライト解除</button>
    </div>
    ${undefHtml}
  </div>`;
}

export function renderStateDiagram(mermaidSrc, transitionItems = []) {
  const parsed = parseStateDiagram(mermaidSrc);
  if (!parsed.supported) {
    return { rendered: false, html: '', parsed };
  }

  const html = `<div class="sd-root">
    ${renderTopFlow(parsed)}
    ${renderBranchesGrid(parsed)}
    ${renderFooter(transitionItems)}
  </div>`;

  return { rendered: true, html, parsed };
}
