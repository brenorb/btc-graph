import cytoscape from "cytoscape";
import dagre from "cytoscape-dagre";

import {
  detectGaps,
  filterGraphByCategories,
  getDirectDependents,
  loadProgressState,
  reconcileSelection,
  sanitizeProgressState,
  saveProgressState,
  searchNodes,
  validateGraphData,
} from "./core/graph";
import { readLocalePreferences, resolveResourceUrl } from "./core/resource-links";
import {
  decodeViewStateFromUrl,
  encodeViewStateToQuery,
  reconcileViewState,
} from "./core/url-state";
import {
  buildNodeAssistantTemplatePrompt,
  renderNodeAssistantSection,
  resolveNodeAssistantContext,
  toggleNodeAssistant,
  type NodeAssistantTemplate,
} from "./core/node-assistant";
import {
  applyCategoryBulkAction,
  compactGraphNodeRows,
  deriveNextProgressState,
  type LabelVisibilityMode,
  resolveCategoryColor,
  resolveGraphColorPalette,
  resolveGraphLayoutSettings,
  resolveLabelText,
  resolveInitialTheme,
  normalizeGraphNodeRows,
  resolveProgressClass,
  resolveProgressStroke,
  resolveNextTheme,
} from "./core/ui-state";
import type {
  GraphData,
  GraphNode,
  NodeProgressState,
  ProgressState,
  StorageLike,
} from "./core/types";

cytoscape.use(dagre);

const PROGRESS_LABELS: Record<ProgressState, string> = {
  need_to_learn: "Need to learn",
  learning: "Learning",
  know_it: "Know it",
};

interface AppState {
  data: GraphData;
  nodeById: Map<string, GraphNode>;
  hiddenCategories: Set<string>;
  selectedId: string | null;
  progress: NodeProgressState;
  cy: cytoscape.Core;
  categories: string[];
  categoryColors: Map<string, string>;
  storage: StorageLike | undefined;
  assistantOpenNodeId: string | null;
  assistantDraftPrompts: Record<string, string>;
  expandedGapNodeIds: Set<string>;
  viewportMode: "desktop" | "mobile";
  labelMode: LabelVisibilityMode;
  mobileToolsOpen: boolean;
  detailHideHandle: number | null;
  mobileToolsHideHandle: number | null;
  donateModalOpen: boolean;
  donateFeedbackResetHandle: number | null;
  donateModalHideHandle: number | null;
  helpModalOpen: boolean;
  helpModalHideHandle: number | null;
}

const NODE_ASSISTANT_CHAT_URL = "https://chatgpt.com/?q=";
const MOBILE_BREAKPOINT = 820;
const LIGHTNING_ADDRESS = "breno@bipa.app";
const LIGHTNING_URI = `lightning:${LIGHTNING_ADDRESS}`;
const DONATION_QR_IMAGE_URL = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&format=svg&data=${encodeURIComponent(LIGHTNING_URI)}`;
const HELP_MODAL_STORAGE_KEY = "btc-graph-help-seen";
const MOTION_DURATION_MS = 220;
const LOGO_MARK_URL = `${import.meta.env.BASE_URL}brand/logo-mark.png`;
const LOGO_MARK_WHITE_URL = `${import.meta.env.BASE_URL}brand/logo-mark-white.png`;

function buildIssueUrl(title: string, body: string) {
  return `https://github.com/brenorb/btc-graph/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

function getCategoryColor(category: string, map: Map<string, string>) {
  if (map.has(category)) {
    return map.get(category)!;
  }

  const color = resolveCategoryColor(category);
  map.set(category, color);
  return color;
}

async function fetchGraphData() {
  const url = `${import.meta.env.BASE_URL}data/graph.json`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load graph data (${response.status})`);
  }

  const data = (await response.json()) as GraphData;
  const validation = validateGraphData(data);
  if (!validation.valid) {
    throw new Error(validation.errors.join("\n"));
  }

  return data;
}

function formatNodeOption(node: GraphNode) {
  return `${node.title} (${node.category})`;
}

function resolveViewportMode(width: number): "desktop" | "mobile" {
  return width <= MOBILE_BREAKPOINT ? "mobile" : "desktop";
}

function resolveResourceHref(resource: GraphNode["resources"][number]) {
  return resolveResourceUrl(resource, readLocalePreferences(navigator));
}

function createLayout(root: HTMLElement) {
  root.innerHTML = `
    <div class="layout">
      <header class="header">
        <div class="brand">
          <span class="brand-mark-frame" aria-hidden="true">
            <img
              class="brand-mark"
              data-theme-logo
              data-logo-light="${LOGO_MARK_URL}"
              data-logo-dark="${LOGO_MARK_WHITE_URL}"
              src="${LOGO_MARK_URL}"
              alt=""
              width="40"
              height="52"
            />
          </span>
          <div class="brand-copy">
            <h1 class="brand-title">Bitcoin Learning Graph</h1>
            <div class="brand-subtitle">Map your understanding, expose gaps, keep moving.</div>
          </div>
        </div>
        <div class="header-actions">
          <div class="header-link-group">
            <a class="btn" target="_blank" rel="noreferrer" data-issue-link="add-concept">Add concept</a>
            <button class="btn" type="button" data-donate-trigger="header">Donate</button>
          </div>
          <button
            class="icon-btn help-toggle"
            id="help-toggle"
            type="button"
            aria-label="Open the site guide"
            title="How to use this site"
          >
            ?
          </button>
          <button class="icon-btn" id="theme-toggle" aria-label="Toggle theme">◐</button>
        </div>
      </header>

      <section class="main-panel">
        <div class="controls primary-controls">
          <div class="floating">
            <input type="search" id="search-input" placeholder="Search concepts..." autocomplete="off" />
            <div id="search-results" class="search-results" role="listbox"></div>
          </div>
          <button class="btn" id="clear-filters">Reset filters</button>
          <button
            class="btn mobile-only"
            id="mobile-tools-toggle"
            type="button"
            aria-expanded="false"
            aria-controls="mobile-tools-panel"
          >
            Filters & actions
          </button>
        </div>
        <div class="mobile-tools-overlay" id="mobile-tools-overlay" hidden></div>
        <div class="mobile-tools-panel" id="mobile-tools-panel">
          <div class="mobile-tools-header">
            <div class="footer-title">Filters & actions</div>
            <button
              class="icon-btn"
              id="mobile-tools-close"
              type="button"
              aria-label="Close filters and actions"
            >
              ✕
            </button>
          </div>
          <div class="controls secondary-controls">
            <div class="label-controls">
              <button class="btn" id="select-all-categories" type="button">Select all categories</button>
              <button class="btn" id="deselect-all-categories" type="button">Deselect all categories</button>
              <button class="btn" id="show-labels" type="button">Show all labels</button>
              <button class="btn" id="hide-labels" type="button">Hide all labels</button>
            </div>
            <button class="btn" id="export-progress">Export progress</button>
            <label class="btn" id="import-progress-label" for="import-progress-input">Import progress</label>
            <input id="import-progress-input" type="file" accept="application/json" hidden />
          </div>
          <div class="controls legend" id="legend"></div>
          <div class="mobile-shortcuts">
            <a class="btn" target="_blank" rel="noreferrer" data-issue-link="add-concept">Add concept</a>
            <button class="btn" type="button" data-donate-trigger="mobile">Donate</button>
            <a class="btn" target="_blank" rel="noreferrer" href="https://github.com/brenorb/btc-graph">Repository</a>
            <a class="btn" target="_blank" rel="noreferrer" href="https://github.com/brenorb/btc-graph/issues">Issues</a>
            <a
              class="btn"
              target="_blank"
              rel="noreferrer"
              href="https://github.com/brenorb/btc-graph/blob/master/CONTRIBUTING.md"
            >
              Contribute
            </a>
          </div>
        </div>
        <div class="graph-stage">
          <div id="graph"></div>
          <div class="graph-hint" aria-hidden="true">
            <span>Click a node to explore</span>
            <span class="graph-hint-divider">·</span>
            <span>Prerequisites flow upward</span>
          </div>
          <div class="graph-controls">
            <button class="icon-btn" id="graph-zoom-in" type="button" aria-label="Zoom in">+</button>
            <button class="icon-btn" id="graph-zoom-out" type="button" aria-label="Zoom out">-</button>
            <button class="btn graph-fit-btn" id="graph-zoom-fit" type="button">Fit</button>
          </div>
        </div>
      </section>

      <div class="detail-backdrop" id="detail-backdrop" hidden></div>
      <aside class="detail-panel" id="detail-panel">
        <div class="detail-panel-top">
          <div class="mobile-sheet-handle"></div>
          <button class="icon-btn detail-close-btn" id="detail-close" type="button" aria-label="Close details">
            ✕
          </button>
        </div>
        <div id="detail-content" class="meta">Select a node to inspect prerequisites, resources, and progress.</div>
      </aside>
      <div class="help-backdrop" id="help-backdrop" hidden></div>
      <section class="help-modal" id="help-modal" role="dialog" aria-modal="true" aria-label="How to use this site" hidden>
        <div class="help-modal-header">
          <div>
            <div class="help-kicker">Quick guide</div>
          </div>
          <button class="icon-btn" id="help-close" type="button" aria-label="Close site guide">✕</button>
        </div>
        <div class="help-intro">
          <p>
            <strong>Bitcoin Learning Graph</strong> is a public learning guide for Bitcoin
            self-study. It helps you see what to learn next, what can wait, and where your gaps
            are, using a concept map organized by prerequisite relationships.
          </p>
        </div>
        <div class="help-steps">
          <div class="help-step">
            <span class="help-step-index" aria-hidden="true">1</span>
            <div>
              <strong>Explore the graph.</strong>
              <div class="meta">Each node is one concept. Follow the arrows upward to see what each concept unlocks.</div>
            </div>
          </div>
          <div class="help-step">
            <span class="help-step-index" aria-hidden="true">2</span>
            <div>
              <strong>Learn the topic.</strong>
              <div class="meta">Open any node to read the summary, browse curated resources, and use the AI helper to dig deeper.</div>
            </div>
          </div>
          <div class="help-step">
            <span class="help-step-index" aria-hidden="true">3</span>
            <div>
              <strong>Track your progress.</strong>
              <div class="meta">Use Need to learn, Learning, and Know it to track progress, discover your gaps, and decide what to study next.</div>
            </div>
          </div>
        </div>
        <div class="help-callout">
          This is a community-driven education project. Bitcoin never stops evolving, so
          contribute to help keep the graph and its learning resources improving.
        </div>
        <div class="help-actions">
          <button class="btn primary" id="help-dismiss" type="button">Start exploring</button>
        </div>
      </section>
      <div class="donate-backdrop" id="donate-backdrop" hidden></div>
      <section class="donate-modal" id="donate-modal" role="dialog" aria-modal="true" aria-labelledby="donate-title" hidden>
        <div class="donate-modal-header">
          <div>
            <div class="footer-title" id="donate-title">Support the project</div>
            <div class="meta">Scan the QR code or use the Lightning address below.</div>
          </div>
          <button class="icon-btn" id="donate-close" type="button" aria-label="Close donation dialog">✕</button>
        </div>
        <button
          class="donate-qr-trigger"
          id="donate-qr-copy"
          type="button"
          aria-label="Copy Lightning address"
          title="Copy Lightning address"
        >
          <img
            class="donate-qr"
            id="donate-qr"
            src="${DONATION_QR_IMAGE_URL}"
            alt="Lightning donation QR code for ${LIGHTNING_ADDRESS}"
            loading="lazy"
          />
        </button>
        <div class="donate-actions">
          <a class="btn" id="donate-open-wallet" href="${LIGHTNING_URI}">Open wallet</a>
        </div>
        <div class="meta donate-feedback" id="donate-copy-feedback" aria-live="polite" hidden></div>
      </section>

      <footer class="site-footer">
        <div class="footer-main">
          <img
            class="footer-mark"
            data-theme-logo
            data-logo-light="${LOGO_MARK_URL}"
            data-logo-dark="${LOGO_MARK_WHITE_URL}"
            src="${LOGO_MARK_URL}"
            alt=""
            width="30"
            height="39"
          />
          <div>
            <div class="footer-title">Bitcoin Learning Graph</div>
            <div class="meta">Static, open-source concept map for structured Bitcoin learning.</div>
          </div>
        </div>
        <div class="footer-links">
          <a class="footer-link" target="_blank" rel="noreferrer" data-issue-link="generic-change">Suggest change</a>
          <a class="footer-link" target="_blank" rel="noreferrer" href="https://btc-graph.brenorb.com/library/">Library</a>
          <button class="footer-link footer-link-button" type="button" data-donate-trigger="footer">Donate</button>
        </div>
        <div class="footer-socials" aria-label="Social links">
          <a class="footer-social-link" target="_blank" rel="noreferrer" href="https://github.com/brenorb/btc-graph" aria-label="GitHub">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2C6.48 2 2 6.58 2 12.22c0 4.5 2.87 8.31 6.84 9.66.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.74-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .08 1.53 1.05 1.53 1.05.9 1.56 2.35 1.11 2.92.85.09-.67.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.09 0-1.13.39-2.05 1.03-2.77-.1-.26-.45-1.31.1-2.72 0 0 .84-.28 2.75 1.06A9.36 9.36 0 0 1 12 6.84c.85 0 1.7.12 2.5.35 1.91-1.34 2.75-1.06 2.75-1.06.55 1.41.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.77 0 3.96-2.35 4.82-4.58 5.08.36.31.67.93.67 1.87 0 1.35-.01 2.43-.01 2.76 0 .27.18.6.69.49A10.22 10.22 0 0 0 22 12.22C22 6.58 17.52 2 12 2z"/>
            </svg>
          </a>
          <a class="footer-social-link" target="_blank" rel="noreferrer" href="https://brenorb.com" aria-label="Personal website">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2a10 10 0 1 0 10 10A10.01 10.01 0 0 0 12 2zm6.93 9h-3.11a15.74 15.74 0 0 0-1.38-5A8.04 8.04 0 0 1 18.93 11zM12 4.04c1.09 1.31 1.93 3.32 2.26 5.96H9.74C10.07 7.36 10.91 5.35 12 4.04zM9.56 6a15.74 15.74 0 0 0-1.38 5H5.07A8.04 8.04 0 0 1 9.56 6zM4.26 13h3.92a16.9 16.9 0 0 0 1.06 5.1A8.04 8.04 0 0 1 4.26 13zm7.74 6.96c-1.09-1.31-1.93-3.32-2.26-5.96h4.52c-.33 2.64-1.17 4.65-2.26 5.96zM14.44 18.1A16.9 16.9 0 0 0 15.5 13h3.92a8.04 8.04 0 0 1-4.98 5.1z"/>
            </svg>
          </a>
          <a class="footer-social-link" target="_blank" rel="noreferrer" href="https://x.com/brenorb" aria-label="X (Twitter)">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18.9 2H22l-6.77 7.73L23.2 22h-6.27l-4.91-6.43L6.4 22H3.3l7.24-8.26L.8 2h6.43l4.45 5.88L18.9 2zm-1.1 18h1.73L6.33 3.9H4.48L17.8 20z"/>
            </svg>
          </a>
        </div>
      </footer>
    </div>
  `;

  root.querySelectorAll<HTMLAnchorElement>('[data-issue-link="add-concept"]').forEach((link) => {
    link.href = buildIssueUrl(
      "Add concept",
      [
        "## New concept",
        "- Title:",
        "- Proposed id:",
        "- Category:",
        "- Description:",
        "",
        "## Dependencies",
        "- Prerequisite node ids:",
        "- Post-requisite node ids (nodes that depend on this concept):",
        "",
        "## Resources",
        "- Resource links:",
      ].join("\n"),
    );
  });

  root.querySelectorAll<HTMLAnchorElement>('[data-issue-link="generic-change"]').forEach((link) => {
    link.href = buildIssueUrl(
      "Suggest change",
      [
        "## What should change?",
        "",
        "## Why?",
        "",
        "## Optional references",
        "",
      ].join("\n"),
    );
  });
}

function getSafeStorage(): StorageLike | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readStorageItem(storage: StorageLike | undefined, key: string) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorageItem(storage: StorageLike | undefined, key: string, value: string) {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage write failures (private mode, quota, policy).
  }
}

function shouldAutoOpenHelpModal(storage: StorageLike | undefined) {
  return readStorageItem(storage, HELP_MODAL_STORAGE_KEY) !== "1";
}

function syncThemeLogos(theme: "light" | "dark") {
  document.querySelectorAll<HTMLImageElement>("[data-theme-logo]").forEach((image) => {
    const lightSrc = image.dataset.logoLight;
    const darkSrc = image.dataset.logoDark;
    const nextSrc = theme === "dark" ? darkSrc : lightSrc;
    if (nextSrc) {
      image.src = nextSrc;
    }
  });
}

function themeSetup(storage: StorageLike | undefined) {
  const themeRoot = document.documentElement;
  const stored = readStorageItem(storage, "btc-graph-theme");
  const preferredDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = resolveInitialTheme(stored, preferredDark);
  themeRoot.dataset.theme = theme;
  syncThemeLogos(theme);

  const button = document.querySelector<HTMLButtonElement>("#theme-toggle");
  button?.addEventListener("click", () => {
    const currentTheme = themeRoot.dataset.theme === "dark" ? "dark" : "light";
    const nextTheme = resolveNextTheme(currentTheme);
    themeRoot.dataset.theme = nextTheme;
    syncThemeLogos(nextTheme);
    writeStorageItem(storage, "btc-graph-theme", nextTheme);
  });
}

function setProgress(state: AppState, nodeId: string, next: ProgressState) {
  const current = state.progress[nodeId]?.state ?? null;
  const resolved = deriveNextProgressState(current, next);
  if (!resolved) {
    delete state.progress[nodeId];
  } else {
    state.progress[nodeId] = {
      state: resolved,
      updatedAt: new Date().toISOString(),
    };
  }
  saveProgressState(state.storage, state.progress);
}

function buildNodeAssistantChatHref(prompt: string) {
  return `${NODE_ASSISTANT_CHAT_URL}${encodeURIComponent(prompt)}`;
}

function buildNodeSelectionHref(state: AppState, nodeId: string) {
  const hiddenCategories = new Set(state.hiddenCategories);
  const node = state.nodeById.get(nodeId);
  if (node) {
    hiddenCategories.delete(node.category);
  }

  return encodeViewStateToQuery({
    selectedId: nodeId,
    hiddenCategories,
  });
}

function renderNodeReferences(state: AppState, nodeIds: string[]) {
  if (nodeIds.length === 0) {
    return "None";
  }

  return nodeIds
    .map((id) => {
      const node = state.nodeById.get(id);
      const label = node?.title ?? id;
      return `<a href="${buildNodeSelectionHref(state, id)}" data-node-link-id="${id}">${label}</a>`;
    })
    .join(", ");
}

function renderGapDisclosure(state: AppState, nodeId: string, gaps: string[]) {
  if (gaps.length === 0) {
    return "";
  }

  const expanded = state.expandedGapNodeIds.has(nodeId);
  const visibleGaps = expanded ? gaps : gaps.slice(0, 2);
  const hiddenCount = Math.max(0, gaps.length - visibleGaps.length);

  return `
    <div class="gaps detail-section">
      <h3>Gaps to fill</h3>
      <div class="gaps-content">
        <div>${renderNodeReferences(state, visibleGaps)}</div>
        ${
          hiddenCount > 0 || expanded
            ? `
              <button
                class="btn gaps-toggle"
                type="button"
                data-gap-toggle="${nodeId}"
                aria-expanded="${expanded ? "true" : "false"}"
              >
                ${expanded ? "Show less" : `... ${hiddenCount} more`}
              </button>
            `
            : ""
        }
      </div>
    </div>
  `;
}

function focusNodeInGraph(state: AppState, nodeId: string) {
  const graphNode = state.cy.getElementById(nodeId);
  if (graphNode.nonempty()) {
    state.cy.animate({
      center: { eles: graphNode },
      zoom: Math.max(state.cy.zoom(), 1.25),
      duration: 280,
    });
  }
}

function selectNode(state: AppState, root: HTMLElement, nodeId: string) {
  const node = state.nodeById.get(nodeId);
  if (!node) {
    return;
  }

  if (state.selectedId !== nodeId) {
    state.assistantOpenNodeId = null;
  }

  state.hiddenCategories.delete(node.category);
  state.selectedId = nodeId;
  state.mobileToolsOpen = false;
  rerenderGraph(state, root);
  focusNodeInGraph(state, nodeId);
}

function renderLegend(state: AppState, root: HTMLElement, onChange: () => void) {
  const legend = root.querySelector<HTMLElement>("#legend");
  if (!legend) return;

  legend.innerHTML = "";
  for (const category of state.categories) {
    const item = document.createElement("button");
    const isHidden = state.hiddenCategories.has(category);
    item.className = `legend-item${isHidden ? " off" : ""}`;
    item.type = "button";
    item.innerHTML = `<span class="legend-dot" style="background:${getCategoryColor(category, state.categoryColors)}"></span>${category}`;
    item.addEventListener("click", () => {
      if (state.hiddenCategories.has(category)) {
        state.hiddenCategories.delete(category);
      } else {
        state.hiddenCategories.add(category);
      }
      onChange();
    });
    legend.appendChild(item);
  }
}

function syncResponsiveLayout(state: AppState, root: HTMLElement) {
  state.viewportMode = resolveViewportMode(window.innerWidth);
  if (state.viewportMode === "desktop") {
    state.mobileToolsOpen = false;
  }

  const layout = root.querySelector<HTMLElement>(".layout");
  const detailBackdrop = root.querySelector<HTMLElement>("#detail-backdrop");
  const helpBackdrop = root.querySelector<HTMLElement>("#help-backdrop");
  const helpModal = root.querySelector<HTMLElement>("#help-modal");
  const donateBackdrop = root.querySelector<HTMLElement>("#donate-backdrop");
  const donateModal = root.querySelector<HTMLElement>("#donate-modal");
  const mobileToolsOverlay = root.querySelector<HTMLElement>("#mobile-tools-overlay");
  const mobileToolsPanel = root.querySelector<HTMLElement>("#mobile-tools-panel");
  const mobileToolsToggle = root.querySelector<HTMLButtonElement>("#mobile-tools-toggle");

  const detailOpen = state.viewportMode === "mobile" && Boolean(state.selectedId);
  const mobileToolsVisible = state.viewportMode === "mobile" && state.mobileToolsOpen;

  layout?.setAttribute("data-viewport-mode", state.viewportMode);

  syncAnimatedGroup(
    [detailBackdrop],
    detailOpen,
    () => state.detailHideHandle,
    (handle) => {
      state.detailHideHandle = handle;
    },
  );
  syncAnimatedGroup(
    [mobileToolsOverlay],
    mobileToolsVisible,
    () => state.mobileToolsHideHandle,
    (handle) => {
      state.mobileToolsHideHandle = handle;
    },
  );
  syncAnimatedGroup(
    [helpBackdrop, helpModal],
    state.helpModalOpen,
    () => state.helpModalHideHandle,
    (handle) => {
      state.helpModalHideHandle = handle;
    },
  );
  syncAnimatedGroup(
    [donateBackdrop, donateModal],
    state.donateModalOpen,
    () => state.donateModalHideHandle,
    (handle) => {
      state.donateModalHideHandle = handle;
    },
  );

  mobileToolsPanel?.classList.toggle("open", mobileToolsVisible);
  mobileToolsToggle?.setAttribute("aria-expanded", String(mobileToolsVisible));
  document.body.classList.toggle(
    "overlay-open",
    detailOpen || mobileToolsVisible || state.helpModalOpen || state.donateModalOpen,
  );
}

function syncAnimatedGroup(
  elements: Array<HTMLElement | null>,
  open: boolean,
  getHideHandle: () => number | null,
  setHideHandle: (handle: number | null) => void,
) {
  const visibleElements = elements.filter((element): element is HTMLElement => Boolean(element));
  const currentHandle = getHideHandle();
  if (currentHandle !== null) {
    window.clearTimeout(currentHandle);
    setHideHandle(null);
  }

  if (open) {
    visibleElements.forEach((element) => {
      element.hidden = false;
      element.classList.add("open");
    });
    return;
  }

  const wasVisible = visibleElements.some((element) => !element.hidden);
  visibleElements.forEach((element) => element.classList.remove("open"));
  if (!wasVisible) {
    visibleElements.forEach((element) => {
      element.hidden = true;
    });
    return;
  }

  const hide = () => {
    visibleElements.forEach((element) => {
      element.hidden = true;
    });
    setHideHandle(null);
  };
  const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : MOTION_DURATION_MS;
  setHideHandle(window.setTimeout(hide, duration));
}

function setHelpModalOpen(state: AppState, root: HTMLElement, open: boolean) {
  state.helpModalOpen = open;
  if (open) {
    state.mobileToolsOpen = false;
    state.donateModalOpen = false;
  }
  syncResponsiveLayout(state, root);
}

function setDonateModalOpen(state: AppState, root: HTMLElement, open: boolean) {
  state.donateModalOpen = open;
  if (state.donateFeedbackResetHandle !== null) {
    window.clearTimeout(state.donateFeedbackResetHandle);
    state.donateFeedbackResetHandle = null;
  }
  if (open) {
    state.mobileToolsOpen = false;
    state.helpModalOpen = false;
  }
  const donateFeedback = root.querySelector<HTMLElement>("#donate-copy-feedback");
  if (donateFeedback) {
    donateFeedback.hidden = true;
    donateFeedback.textContent = "";
  }
  syncResponsiveLayout(state, root);
}

function closeDetails(state: AppState, root: HTMLElement) {
  if (!state.selectedId) {
    return;
  }

  state.selectedId = null;
  state.assistantOpenNodeId = null;
  renderDetails(state, root);
  refreshLabels(state);
  syncUrlState(state);
}

function renderDetails(state: AppState, root: HTMLElement) {
  const detail = root.querySelector<HTMLElement>("#detail-content");
  const panel = root.querySelector<HTMLElement>("#detail-panel");
  if (!detail || !panel) return;

  if (!state.selectedId) {
    state.assistantOpenNodeId = null;
    panel.classList.remove("open");
    detail.className = "meta";
    detail.textContent = "Select a node to inspect prerequisites, resources, and progress.";
    syncResponsiveLayout(state, root);
    return;
  }

  const node = state.nodeById.get(state.selectedId);
  if (!node) {
    return;
  }

  panel.classList.add("open");
  syncResponsiveLayout(state, root);

  const currentState = state.progress[node.id]?.state ?? null;
  const gaps = detectGaps(state.data, state.progress, node.id);
  const assistantContext = resolveNodeAssistantContext({
    data: state.data,
    node,
    progressState: currentState,
    gaps,
  });
  const fallbackAssistantPrompt = buildNodeAssistantTemplatePrompt(assistantContext, "summarize");
  const currentAssistantPrompt = state.assistantDraftPrompts[node.id] ?? fallbackAssistantPrompt;
  state.assistantDraftPrompts[node.id] = currentAssistantPrompt;
  const assistantSection = renderNodeAssistantSection(assistantContext, {
    open: state.assistantOpenNodeId === node.id,
    promptValue: currentAssistantPrompt,
    openChatHref: buildNodeAssistantChatHref(currentAssistantPrompt),
  });

  const resources =
    node.resources.length > 0
      ? `<div class="resources">${node.resources
          .map(
            (resource) => `
              <div class="resource">
                <div class="resource-type">${resource.type}</div>
                <a href="${resolveResourceHref(resource)}" target="_blank" rel="noreferrer">${resource.title}</a>
                ${resource.freeUrl ? `<div class="meta"><a data-free-resource-link href="${resource.freeUrl.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}" target="_blank" rel="noreferrer">Read free</a></div>` : ""}
                ${resource.notes ? `<div class="meta">${resource.notes}</div>` : ""}
              </div>
            `,
          )
          .join("")}</div>`
      : `<div class="meta">No resources curated yet.</div>`;
  const dependents = getDirectDependents(state.data, node.id);

  detail.className = "detail-stack";
  detail.innerHTML = `
    <div class="detail-heading">
      <div>
        <h2 class="detail-title">${node.title}</h2>
        <div class="meta">${node.category} • Estimated ${node.estimatedTime}</div>
      </div>
      <a class="btn" target="_blank" rel="noreferrer" href="${buildIssueUrl(
        `Suggest change: ${node.title}`,
        [
          `## Node`,
          `- id: ${node.id}`,
          `- title: ${node.title}`,
          "",
          "## What should change?",
          "",
          "## Why?",
          "",
          "## Suggested resources",
          "",
        ].join("\n"),
      )}">Suggest change</a>
    </div>
    <p>${node.description}</p>
    <div class="detail-adjacency">
      <div class="meta"><strong>Prerequisites:</strong> ${renderNodeReferences(state, node.prerequisites)}</div>
      <div class="meta"><strong>Dependents:</strong> ${renderNodeReferences(
        state,
        dependents.map((candidate) => candidate.id),
      )}</div>
      ${node.related?.length
        ? `<div class="meta"><strong>Related topics:</strong> ${renderNodeReferences(state, node.related)}</div>`
        : ""}
    </div>

    ${renderGapDisclosure(state, node.id, gaps)}

    <div class="detail-section">
      <div class="progress-controls" role="group" aria-label="Progress state">
        ${Object.entries(PROGRESS_LABELS)
          .map(([value, label]) => {
            const active = currentState === value;
            return `<button class="progress-btn ${active ? "primary" : ""}" data-state="${value}">${label}</button>`;
          })
          .join("")}
      </div>
    </div>

    <div class="detail-section">
      <h3>Resources</h3>
      ${resources}
    </div>

    ${assistantSection}
  `;

  detail.querySelectorAll<HTMLButtonElement>("[data-state]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.state as ProgressState;
      setProgress(state, node.id, next);
      renderDetails(state, root);
      syncNodeClasses(state);
    });
  });

  detail.querySelector<HTMLButtonElement>(`[data-node-ai-toggle="${node.id}"]`)?.addEventListener(
    "click",
    () => {
      state.assistantOpenNodeId = toggleNodeAssistant(state.assistantOpenNodeId, node.id);
      renderDetails(state, root);
    },
  );

  detail.querySelector<HTMLButtonElement>(`[data-gap-toggle="${node.id}"]`)?.addEventListener(
    "click",
    () => {
      if (state.expandedGapNodeIds.has(node.id)) {
        state.expandedGapNodeIds.delete(node.id);
      } else {
        state.expandedGapNodeIds.add(node.id);
      }
      renderDetails(state, root);
    },
  );

  if (state.assistantOpenNodeId === node.id) {
    const promptInput = detail.querySelector<HTMLTextAreaElement>("#node-ai-prompt");
    const openChatLink = detail.querySelector<HTMLAnchorElement>(
      `[data-node-ai-open-chat="${node.id}"]`,
    );

    const syncAssistantPrompt = (nextPrompt: string) => {
      state.assistantDraftPrompts[node.id] = nextPrompt;
      if (promptInput && promptInput.value !== nextPrompt) {
        promptInput.value = nextPrompt;
      }
      if (openChatLink) {
        openChatLink.href = buildNodeAssistantChatHref(nextPrompt);
      }
    };

    promptInput?.addEventListener("input", () => {
      syncAssistantPrompt(promptInput.value);
    });

    detail.querySelectorAll<HTMLButtonElement>("[data-node-ai-template]").forEach((button) => {
      button.addEventListener("click", () => {
        const template = button.dataset.nodeAiTemplate as NodeAssistantTemplate | undefined;
        if (!template) return;
        syncAssistantPrompt(buildNodeAssistantTemplatePrompt(assistantContext, template));
        promptInput?.focus();
      });
    });

    detail
      .querySelector<HTMLButtonElement>(`[data-node-ai-copy="${node.id}"]`)
      ?.addEventListener("click", async () => {
        const value = promptInput?.value ?? state.assistantDraftPrompts[node.id];
        syncAssistantPrompt(value);
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          window.prompt("Copy your node prompt:", value);
        }
      });
  }

  detail.querySelectorAll<HTMLAnchorElement>("[data-node-link-id]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const nodeId = link.dataset.nodeLinkId;
      if (!nodeId) {
        return;
      }

      selectNode(state, root, nodeId);
    });
  });
}

function replayCssAnimation(element: HTMLElement | null, className: string) {
  if (!element) return;
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function syncNodeClasses(state: AppState) {
  for (const node of state.cy.nodes()) {
    node.removeClass("state-need_to_learn state-learning state-know_it contextual");

    const id = node.id();
    const progressClass = resolveProgressClass(state.progress[id]?.state ?? null);
    if (progressClass) {
      node.addClass(progressClass);
    }
    if (node.data("contextual")) {
      node.addClass("contextual");
    }
  }
}

function refreshLabels(state: AppState) {
  for (const node of state.cy.nodes()) {
    const title = node.data("title");
    const isHovered = Boolean(node.data("hovered"));
    const isSelected = node.id() === state.selectedId;
    const mode =
      state.labelMode === "all" || ((isHovered || isSelected) && state.labelMode !== "all")
        ? "all"
        : "none";
    node.data("label", resolveLabelText(mode, title, isHovered));
  }
}

function renderCategoryBulkControls(state: AppState, root: HTMLElement) {
  const selectAllButton = root.querySelector<HTMLButtonElement>("#select-all-categories");
  const deselectAllButton = root.querySelector<HTMLButtonElement>("#deselect-all-categories");
  const showLabelsButton = root.querySelector<HTMLButtonElement>("#show-labels");
  const hideLabelsButton = root.querySelector<HTMLButtonElement>("#hide-labels");
  if (!selectAllButton || !deselectAllButton || !showLabelsButton || !hideLabelsButton) return;

  selectAllButton.classList.toggle("primary", state.hiddenCategories.size === 0);
  deselectAllButton.classList.toggle("primary", state.hiddenCategories.size === state.categories.length);
  showLabelsButton.classList.toggle("primary", state.labelMode === "all");
  hideLabelsButton.classList.toggle("primary", state.labelMode === "none");
}

function renderSearch(state: AppState, root: HTMLElement) {
  const input = root.querySelector<HTMLInputElement>("#search-input");
  const list = root.querySelector<HTMLElement>("#search-results");
  if (!input || !list) return;

  const value = input.value.trim();
  if (!value) {
    list.innerHTML = "";
    list.classList.remove("open");
    return;
  }

  const results = searchNodes(state.data, value)
    .slice(0, 20);
  list.innerHTML = "";
  list.classList.toggle("open", results.length > 0);

  for (const node of results) {
    const button = document.createElement("button");
    button.className = "search-result";
    button.textContent = formatNodeOption(node);
    button.type = "button";
    button.addEventListener("click", () => {
      selectNode(state, root, node.id);
      list.classList.remove("open");
      input.value = "";
    });
    list.appendChild(button);
  }
}

function computeElements(state: AppState) {
  const palette = resolveGraphColorPalette(
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const filtered = filterGraphByCategories(state.data, state.hiddenCategories);
  const contextualIds = new Set(filtered.contextualNodes.map((node) => node.id));
  const strictVisibleIds = new Set(filtered.visibleNodes.map((node) => node.id));

  const nodes = [...filtered.visibleNodes, ...filtered.contextualNodes].map((node) => ({
    data: {
      id: node.id,
      title: node.title,
      category: node.category,
      label: "",
      contextual: contextualIds.has(node.id),
      color: contextualIds.has(node.id)
        ? palette.contextualNodeFill
        : getCategoryColor(node.category, state.categoryColors),
      borderColor: palette.nodeBorder,
      labelColor: palette.nodeLabel,
      labelBackgroundColor: palette.labelBackground,
    },
  }));

  const visibleIds = filtered.visibleIds;
  const edges = state.data.nodes.flatMap((node) =>
    node.prerequisites
      .filter((prerequisite) => visibleIds.has(prerequisite) && visibleIds.has(node.id))
      .map((prerequisite) => ({
        data: {
          id: `${prerequisite}->${node.id}`,
          source: prerequisite,
          target: node.id,
          lineColor: palette.edge,
          opacity:
            contextualIds.has(prerequisite) || contextualIds.has(node.id)
              ? 0.45
              : 0.74,
        },
      })),
  );

  return { nodes, edges, strictVisibleIds };
}

function measureGraphTitleWidths(data: GraphData): Map<string, number> {
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
    return new Map(data.nodes.map((node) => [node.id, node.title.length * 6]));
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    return new Map(data.nodes.map((node) => [node.id, node.title.length * 6]));
  }

  context.font = '10px "Archivo", sans-serif';
  return new Map(
    data.nodes.map((node) => [
      node.id,
      Math.min(120, context.measureText(node.title).width) + 6,
    ]),
  );
}

function applyGraphTheme(state: AppState) {
  const palette = resolveGraphColorPalette(
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );

  for (const node of state.cy.nodes()) {
    node.data("labelColor", palette.nodeLabel);
    node.data("labelBackgroundColor", palette.labelBackground);
    node.data("borderColor", palette.nodeBorder);

    if (Boolean(node.data("contextual"))) {
      node.data("color", palette.contextualNodeFill);
    }
  }

  for (const edge of state.cy.edges()) {
    edge.data("lineColor", palette.edge);
  }
}

function wireExportImport(state: AppState, root: HTMLElement) {
  root.querySelector<HTMLButtonElement>("#export-progress")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.progress, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "btc-graph-progress.json";
    link.click();
    URL.revokeObjectURL(url);
  });

  root
    .querySelector<HTMLInputElement>("#import-progress-input")
    ?.addEventListener("change", async (event) => {
      const target = event.target as HTMLInputElement;
      const file = target.files?.[0];
      if (!file) return;

      try {
        const text = await file.text();
        const parsed = sanitizeProgressState(JSON.parse(text));
        for (const [id, entry] of Object.entries(parsed)) {
          if (state.nodeById.has(id)) {
            state.progress[id] = entry;
          }
        }
        saveProgressState(state.storage, state.progress);
        renderDetails(state, root);
        syncNodeClasses(state);
      } catch {
        window.alert("Invalid progress file.");
      } finally {
        target.value = "";
      }
    });
}

function readViewStateFromUrl(state: AppState) {
  return reconcileViewState(decodeViewStateFromUrl(window.location.href), {
    validNodeIds: new Set(state.nodeById.keys()),
    validCategories: new Set(state.categories),
  });
}

function syncUrlState(state: AppState) {
  const query = encodeViewStateToQuery({
    selectedId: state.selectedId,
    hiddenCategories: state.hiddenCategories,
  });
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = `${window.location.pathname}${query}${window.location.hash}`;
  if (current !== next) {
    window.history.replaceState(null, "", next);
  }
}

function rerenderGraph(state: AppState, root: HTMLElement) {
  state.viewportMode = resolveViewportMode(window.innerWidth);
  const elements = computeElements(state);
  const previousSelectedId = state.selectedId;
  state.selectedId = reconcileSelection(state.selectedId, elements.strictVisibleIds);
  if (state.selectedId !== previousSelectedId) {
    state.assistantOpenNodeId = null;
  }
  state.cy.elements().remove();
  state.cy.add([...elements.nodes, ...elements.edges]);
  syncNodeClasses(state);

  state.cy.resize();
  state.cy.layout(resolveGraphLayoutSettings(state.viewportMode)).run();
  const normalizedRows = compactGraphNodeRows(
    state.data,
    normalizeGraphNodeRows(
      state.data,
      Array.from(state.cy.nodes())
        .filter((node) => typeof node.position === "function")
        .map((node) => ({
          id: node.id(),
          x: node.position("x"),
          y: node.position("y"),
        })),
      state.viewportMode,
    ),
    measureGraphTitleWidths(state.data),
    state.viewportMode,
  );
  if (normalizedRows.length > 0) {
    const positionById = new Map(normalizedRows.map((node) => [node.id, node]));
    const applyNormalizedRows = () => {
      for (const node of state.cy.nodes()) {
        if (typeof node.position !== "function") {
          continue;
        }

        const nextPosition = positionById.get(node.id());
        if (!nextPosition) {
          continue;
        }

        node.position({
          x: nextPosition.x,
          y: nextPosition.y,
        });
      }
    };

    if (typeof state.cy.batch === "function") {
      state.cy.batch(applyNormalizedRows);
    } else {
      applyNormalizedRows();
    }
  }
  state.cy.fit(undefined, state.viewportMode === "mobile" ? 18 : 32);
  replayCssAnimation(root.querySelector<HTMLElement>("#graph"), "graph-enter");

  refreshLabels(state);
  renderCategoryBulkControls(state, root);
  renderLegend(state, root, () => rerenderGraph(state, root));
  renderDetails(state, root);
  syncUrlState(state);
}

function wireInteractions(state: AppState, root: HTMLElement) {
  const setMobileToolsOpen = (open: boolean) => {
    state.mobileToolsOpen = state.viewportMode === "mobile" ? open : false;
    syncResponsiveLayout(state, root);
  };

  state.cy.on("tap", "node", (event) => {
    selectNode(state, root, event.target.id());
  });

  state.cy.on("tap", (event) => {
    if (event.target === state.cy && state.viewportMode === "mobile") {
      closeDetails(state, root);
    }
  });

  state.cy.on("mouseover", "node", (event) => {
    event.target.data("hovered", true);
    refreshLabels(state);
  });

  state.cy.on("mouseout", "node", (event) => {
    event.target.data("hovered", false);
    refreshLabels(state);
  });

  state.cy.on("zoom", () => {
    refreshLabels(state);
  });

  root.querySelector<HTMLInputElement>("#search-input")?.addEventListener("input", () => {
    renderSearch(state, root);
  });

  root.querySelector<HTMLButtonElement>("#clear-filters")?.addEventListener("click", () => {
    state.hiddenCategories.clear();
    rerenderGraph(state, root);
  });

  root.querySelector<HTMLButtonElement>("#select-all-categories")?.addEventListener("click", () => {
    state.hiddenCategories = applyCategoryBulkAction(state.categories, "select_all");
    rerenderGraph(state, root);
  });

  root.querySelector<HTMLButtonElement>("#deselect-all-categories")?.addEventListener("click", () => {
    state.hiddenCategories = applyCategoryBulkAction(state.categories, "deselect_all");
    rerenderGraph(state, root);
  });

  root.querySelector<HTMLButtonElement>("#show-labels")?.addEventListener("click", () => {
    state.labelMode = "all";
    refreshLabels(state);
    renderCategoryBulkControls(state, root);
  });

  root.querySelector<HTMLButtonElement>("#hide-labels")?.addEventListener("click", () => {
    state.labelMode = "none";
    refreshLabels(state);
    renderCategoryBulkControls(state, root);
  });

  root.querySelector<HTMLButtonElement>("#theme-toggle")?.addEventListener("click", () => {
    window.requestAnimationFrame(() => {
      applyGraphTheme(state);
      refreshLabels(state);
    });
  });

  root.querySelector<HTMLButtonElement>("#graph-zoom-in")?.addEventListener("click", () => {
    state.cy.zoom(state.cy.zoom() * 1.22);
    refreshLabels(state);
  });

  root.querySelector<HTMLButtonElement>("#graph-zoom-out")?.addEventListener("click", () => {
    state.cy.zoom(state.cy.zoom() / 1.22);
    refreshLabels(state);
  });

  root.querySelector<HTMLButtonElement>("#graph-zoom-fit")?.addEventListener("click", () => {
    state.cy.fit();
    refreshLabels(state);
  });

  root.querySelector<HTMLButtonElement>("#mobile-tools-toggle")?.addEventListener("click", () => {
    setMobileToolsOpen(!state.mobileToolsOpen);
  });

  root.querySelector<HTMLButtonElement>("#mobile-tools-close")?.addEventListener("click", () => {
    setMobileToolsOpen(false);
  });

  root.querySelector<HTMLButtonElement>("#help-toggle")?.addEventListener("click", () => {
    setHelpModalOpen(state, root, true);
  });

  root.querySelector<HTMLButtonElement>("#help-close")?.addEventListener("click", () => {
    setHelpModalOpen(state, root, false);
  });

  root.querySelector<HTMLButtonElement>("#help-dismiss")?.addEventListener("click", () => {
    setHelpModalOpen(state, root, false);
  });

  root.querySelector<HTMLElement>("#help-backdrop")?.addEventListener("click", () => {
    setHelpModalOpen(state, root, false);
  });

  root.querySelector<HTMLElement>("#mobile-tools-overlay")?.addEventListener("click", () => {
    setMobileToolsOpen(false);
  });

  root.querySelectorAll<HTMLElement>("[data-donate-trigger]").forEach((trigger) => {
    trigger.addEventListener("click", () => {
      setDonateModalOpen(state, root, true);
    });
  });

  root.querySelector<HTMLButtonElement>("#donate-close")?.addEventListener("click", () => {
    setDonateModalOpen(state, root, false);
  });

  root.querySelector<HTMLElement>("#donate-backdrop")?.addEventListener("click", () => {
    setDonateModalOpen(state, root, false);
  });

  root.querySelector<HTMLButtonElement>("#donate-qr-copy")?.addEventListener("click", async () => {
    const donateFeedback = root.querySelector<HTMLElement>("#donate-copy-feedback");
    try {
      await navigator.clipboard.writeText(LIGHTNING_ADDRESS);
      if (state.donateFeedbackResetHandle !== null) {
        window.clearTimeout(state.donateFeedbackResetHandle);
      }
      if (donateFeedback) {
        donateFeedback.textContent = "LN address copied";
        donateFeedback.hidden = false;
      }
      state.donateFeedbackResetHandle = window.setTimeout(() => {
        if (donateFeedback) {
          donateFeedback.hidden = true;
          donateFeedback.textContent = "";
        }
        state.donateFeedbackResetHandle = null;
      }, 1600);
    } catch {
      window.prompt("Copy the Lightning address:", LIGHTNING_ADDRESS);
    }
  });

  root.querySelector<HTMLButtonElement>("#detail-close")?.addEventListener("click", () => {
    closeDetails(state, root);
  });

  root.querySelector<HTMLElement>("#detail-backdrop")?.addEventListener("click", () => {
    closeDetails(state, root);
  });

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (!target.closest(".floating")) {
      root.querySelector<HTMLElement>("#search-results")?.classList.remove("open");
    }
  });

  window.addEventListener("popstate", () => {
    const fromUrl = readViewStateFromUrl(state);
    state.selectedId = fromUrl.selectedId;
    state.hiddenCategories = fromUrl.hiddenCategories;
    state.assistantOpenNodeId = null;
    state.helpModalOpen = false;
    state.donateModalOpen = false;
    rerenderGraph(state, root);
  });

  window.addEventListener("resize", () => {
    const previousMode = state.viewportMode;
    syncResponsiveLayout(state, root);
    state.cy.resize();
    if (state.viewportMode !== previousMode) {
      rerenderGraph(state, root);
      return;
    }

    refreshLabels(state);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }

    if (state.helpModalOpen) {
      setHelpModalOpen(state, root, false);
      return;
    }

    if (state.donateModalOpen) {
      setDonateModalOpen(state, root, false);
      return;
    }

    if (state.mobileToolsOpen) {
      setMobileToolsOpen(false);
      return;
    }

    closeDetails(state, root);
  });
}

function createGraph(container: HTMLElement) {
  return cytoscape({
    container,
    wheelSensitivity: 0.18,
    style: [
      {
        selector: "node",
        style: {
          width: 26,
          height: 26,
          shape: "ellipse",
          label: "data(label)",
          "font-size": 10,
          "text-wrap": "wrap",
          "text-max-width": 120,
          "text-valign": "bottom",
          "text-margin-y": 8,
          "background-color": "data(color)",
          color: "data(labelColor)",
          "text-background-color": "data(labelBackgroundColor)",
          "text-background-opacity": 0.84,
          "text-background-padding": 3,
          "text-background-shape": "roundrectangle",
          "border-width": 1,
          "border-color": "data(borderColor)",
        },
      },
      {
        selector: "edge",
        style: {
          width: 1.2,
          "line-color": "data(lineColor)",
          "target-arrow-shape": "triangle",
          "target-arrow-color": "data(lineColor)",
          "curve-style": "bezier",
          opacity: "data(opacity)",
        },
      },
      {
        selector: ".contextual",
        style: {
          opacity: 0.55,
          "border-color": "#6b7280",
        },
      },
      {
        selector: ".state-need_to_learn",
        style: {
          "border-width": resolveProgressStroke("need_to_learn").borderWidth,
          "border-color": resolveProgressStroke("need_to_learn").borderColor,
        },
      },
      {
        selector: ".state-learning",
        style: {
          "border-width": resolveProgressStroke("learning").borderWidth,
          "border-color": resolveProgressStroke("learning").borderColor,
        },
      },
      {
        selector: ".state-know_it",
        style: {
          "border-width": resolveProgressStroke("know_it").borderWidth,
          "border-color": resolveProgressStroke("know_it").borderColor,
        },
      },
    ],
  });
}

export async function bootstrapApp(root: HTMLElement | null) {
  if (!root) return;

  createLayout(root);
  const storage = getSafeStorage();
  const autoOpenHelpModal = shouldAutoOpenHelpModal(storage);
  if (autoOpenHelpModal) {
    writeStorageItem(storage, HELP_MODAL_STORAGE_KEY, "1");
  }
  themeSetup(storage);

  let data: GraphData;
  try {
    data = await fetchGraphData();
  } catch (error) {
    const detail = root.querySelector<HTMLElement>("#detail-content");
    if (detail) {
      detail.innerHTML = `<div class="gaps"><h3>Unable to load graph</h3><pre>${String(error)}</pre></div>`;
    }
    return;
  }

  const categories = [...new Set(data.nodes.map((node) => node.category))].sort();
  const categoryColors = new Map<string, string>();

  const state: AppState = {
    data,
    nodeById: new Map(data.nodes.map((node) => [node.id, node])),
    hiddenCategories: new Set<string>(),
    selectedId: null,
    progress: loadProgressState(storage),
    cy: createGraph(root.querySelector<HTMLElement>("#graph")!),
    categories,
    categoryColors,
    storage,
    assistantOpenNodeId: null,
    assistantDraftPrompts: {},
    expandedGapNodeIds: new Set<string>(),
    viewportMode: resolveViewportMode(window.innerWidth),
    labelMode: "all",
    mobileToolsOpen: false,
    detailHideHandle: null,
    mobileToolsHideHandle: null,
    donateModalOpen: false,
    donateFeedbackResetHandle: null,
    donateModalHideHandle: null,
    helpModalOpen: autoOpenHelpModal,
    helpModalHideHandle: null,
  };

  const fromUrl = readViewStateFromUrl(state);
  state.selectedId = fromUrl.selectedId;
  state.hiddenCategories = fromUrl.hiddenCategories;

  rerenderGraph(state, root);
  wireInteractions(state, root);
  wireExportImport(state, root);
}
