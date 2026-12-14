import { AMAP_CONFIG, APP_CONFIG } from "./config.js";
import {
  AGENCIES,
  BUDGET_RULES,
  CATEGORY_META,
  LOCATIONS,
  ORIGIN_COSTS,
  SEASONS,
} from "./data.js";
import {
  addDays,
  applyCostDelta,
  applyOffPeak,
  buildItinerary,
  calculateSettlement,
  calculateSunTimes,
  clamp,
  createNode,
  deepClone,
  getBudgetPresets,
  haversine,
  itinerarySummary,
  money,
  refreshBudget,
  routeDistance,
} from "./core.js";
import {
  addSnapshot,
  analyzeLargeExpense,
  applyLocalFeedback,
  buildReminders,
  compareWithVersion,
  evaluateItinerary,
  FEEDBACK_META,
  parseAgentCommand,
  routeFingerprint,
  trimFutureBudget,
} from "./intelligence.js";

const runtimeConfig = { amap: { ...AMAP_CONFIG } };
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const STORAGE_KEY = "qihang-tourism-v1";
const COPY = {
  gentle: {
    label: "温柔治愈",
    hero: "把杭州，走成一条<br><em>从容的线。</em>",
    description:
      "不追赶每一处风景。让湖光、人文与日常，在一条连贯的主线上，慢慢发生。",
    itinerary: "一条主线，慢慢深入杭州",
    memory: "把这条路线，留成一张杭州来信",
    memoryDescription:
      "行程结束后，将走过的节点、季节与旅途数字收进一张专属电子明信片。",
    postcard: "山水有相逢，<br>此程正从容。",
    synced: "已为你同步好每一处细节",
    offPeak: "主线已放轻脚步，拥挤节点已调整到更从容的时段。",
  },
  rational: {
    label: "理性干练",
    hero: "杭州行程，<br><em>一条主线完成。</em>",
    description:
      "以地理聚类减少折返，以时序节点承接全部服务。路线、预算与账单实时一致。",
    itinerary: "主线时序与成本，一屏核对",
    memory: "导出本次行程的数字化摘要",
    memoryDescription: "将路线节点、出行日期与费用数据生成简约线条明信片。",
    postcard: "路线已归档，<br>杭州已抵达。",
    synced: "路线 / 推荐 / 预算已同步",
    offPeak: "已生成错峰主线：高客流节点时间已调整，其他数据同步完成。",
  },
};
const INTEREST_NAMES = {
  photography: "高级出片",
  leisure: "休闲度假",
  culture: "历史人文",
  folk: "民俗体验",
  healing: "散心治愈",
};
const WEATHER_CODES = {
  0: "晴朗",
  1: "大部晴朗",
  2: "局部多云",
  3: "阴天",
  45: "有雾",
  48: "雾凇",
  51: "轻毛毛雨",
  53: "毛毛雨",
  55: "较强毛毛雨",
  61: "小雨",
  63: "中雨",
  65: "大雨",
  71: "小雪",
  73: "中雪",
  75: "大雪",
  80: "阵雨",
  81: "较强阵雨",
  82: "强阵雨",
  95: "雷雨",
};

function defaultDate() {
  const date = addDays(new Date(), 7);
  return date.toISOString().slice(0, 10);
}

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

const saved = loadSaved();
const defaultProfile = {
  origin: "上海",
  startDate: defaultDate(),
  tone: "gentle",
  personality: "solo",
  interest: "photography",
  party: "single",
  partySize: 1,
  days: 3,
  season: "spring",
  intent: "free",
  budgetTier: "medium",
};
const profile = { ...defaultProfile, ...(saved?.profile || {}) };
profile.budgetAmount =
  profile.budgetAmount || getBudgetPresets(profile)[profile.budgetTier];
const state = {
  profile,
  itinerary: saved?.itinerary || buildItinerary(profile),
  selectedDay: 0,
  selectedNodeId: null,
  surveyStep: 0,
  budgetView: "planning",
  showHeat: false,
  showGreenway: true,
  ledgers: saved?.ledgers || {},
  versions: saved?.versions || {},
  agentMessages: [],
  weather: null,
  map: null,
  amapReady: false,
  draggingNode: null,
  toastTimer: null,
  audioContext: null,
};
refreshBudget(state.itinerary, state.profile);

function currentExpenses() {
  return state.ledgers[state.itinerary.id] || [];
}
function people() {
  if (state.profile.party === "single") return ["我"];
  const size = clamp(Number(state.profile.partySize) || 2, 2, 6);
  return [
    "我",
    ...Array.from({ length: size - 1 }, (_, index) => `旅伴 ${index + 1}`),
  ];
}
function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        profile: state.profile,
        itinerary: state.itinerary,
        ledgers: state.ledgers,
        versions: state.versions,
      }),
    );
  } catch {
    /* 隐私模式下仍可完整使用当前会话 */
  }
}
function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>'"]/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[
        character
      ],
  );
}
function icon(name) {
  return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
function formatMoney(value) {
  return `¥${money(value).toLocaleString("zh-CN")}`;
}
function formatDate(dateString) {
  const date = new Date(`${dateString}T12:00:00`);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}
function dayDate(index) {
  return addDays(new Date(`${state.profile.startDate}T12:00:00`), index);
}
function allNodes() {
  return state.itinerary.days.flatMap((day) => day.nodes);
}
function findNode(uid) {
  for (const day of state.itinerary.days) {
    const node = day.nodes.find((item) => item.uid === uid);
    if (node) return { node, day };
  }
  return null;
}
function nodeCost(node) {
  return node.components
    .filter((item) => item.included)
    .reduce((sum, item) => sum + item.cost, 0);
}
function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => element.classList.remove("show"), 3200);
}

function applyTone() {
  const tone = state.profile.tone;
  const copy = COPY[tone];
  document.documentElement.dataset.tone = tone;
  $("#tone-label").textContent = copy.label;
  $("#tone-switch").setAttribute(
    "aria-label",
    `切换为${tone === "gentle" ? "理性干练" : "温柔治愈"}模式`,
  );
  $("#hero-title").innerHTML = copy.hero;
  $("#hero-description").textContent = copy.description;
  $("#itinerary-heading").textContent = copy.itinerary;
  $("#memory-title").textContent = copy.memory;
  $("#memory-description").textContent = copy.memoryDescription;
  $("#route-promise").textContent =
    tone === "gentle"
      ? "地理聚类 · 时序连贯 · 全程联动"
      : `${state.itinerary.days.length} 日 / ${allNodes().length} 节点 / 1 条主线`;
  if (state.map && state.amapReady)
    state.map.setMapStyle(
      tone === "gentle" ? "amap://styles/whitesmoke" : "amap://styles/light",
    );
}

function renderHero() {
  const summary = itinerarySummary(state.itinerary);
  const season = SEASONS[state.profile.season];
  $("#season-badge").textContent =
    `${state.profile.season.toUpperCase()} · 杭州`;
  $("#profile-origin").textContent = `${state.profile.origin}出发`;
  $("#profile-date").textContent =
    `${state.profile.days} 日主线 · ${formatDate(state.profile.startDate)}`;
  $("#stat-days").textContent = String(summary.days).padStart(2, "0");
  $("#stat-nodes").textContent = String(summary.nodes).padStart(2, "0");
  $("#stat-distance").textContent = state.itinerary.budget.distance;
  $("#stat-budget").textContent = formatMoney(state.itinerary.budget.total);
  if (!state.weather) {
    $("#weather-temperature").textContent = "—°";
    $("#weather-summary").textContent = `${season.title} · ${season.window}`;
  }
}

function renderDayTabs() {
  $("#day-tabs").innerHTML = state.itinerary.days
    .map(
      (day, index) =>
        `<button class="day-tab ${index === state.selectedDay ? "active" : ""}" role="tab" aria-selected="${index === state.selectedDay}" data-day="${index}"><span>DAY ${String(day.day).padStart(2, "0")} · ${formatDate(dayDate(index).toISOString().slice(0, 10))}</span><strong>${escapeHtml(day.area)}</strong></button>`,
    )
    .join("");
  $$(".day-tab").forEach((button) =>
    button.addEventListener("click", () => {
      state.selectedDay = Number(button.dataset.day);
      renderItinerary();
      drawFallbackRoute();
    }),
  );
}

function attachmentChips(node) {
  const chips = [
    `<span class="attachment-chip">${icon("camera")}光影机位</span>`,
    `<span class="attachment-chip">${icon("shirt")}${escapeHtml(node.outfit.style)}</span>`,
  ];
  if (node.experience) {
    const included = node.components.find(
      (item) => item.name === node.experience.name,
    )?.included;
    chips.push(
      `<span class="attachment-chip ${included ? "" : "excluded"}">${icon("leaf")}${escapeHtml(node.experience.name)}${included ? "" : " · 备选"}</span>`,
    );
  }
  if (node.boat)
    chips.push(`<span class="attachment-chip">${icon("route")}游船优选</span>`);
  if (node.lowAltitude) {
    const included = node.components.find(
      (item) => item.category === "lowAltitude",
    )?.included;
    chips.push(
      `<span class="attachment-chip ${included ? "" : "excluded"}">${icon("compass")}低空文旅${included ? "" : " · 备选"}</span>`,
    );
  }
  if (node.sound)
    chips.push(`<span class="attachment-chip">${icon("music")}城市声景</span>`);
  return chips.join("");
}

function renderTimeline() {
  const day = state.itinerary.days[state.selectedDay];
  const sun = calculateSunTimes(dayDate(state.selectedDay));
  const seasonal = SEASONS[state.profile.season];
  $("#day-intro").innerHTML =
    `<div><h3>${escapeHtml(day.title)}</h3><p>${formatDate(dayDate(state.selectedDay).toISOString().slice(0, 10))} · ${day.nodes.length} 个节点 · ${escapeHtml(seasonal.tip)}</p></div><span class="sun-chip">日落 ${sun.sunset} · 黄金 ${sun.golden}</span>`;
  $("#timeline").innerHTML = day.nodes
    .map((node, index) => {
      const previous = day.nodes[index - 1];
      const transfer = previous
        ? `${haversine(previous.coords, node.coords).toFixed(1)} km 衔接`
        : "当日起点";
      return `<div class="timeline-node" data-node-wrap="${node.uid}"><time class="node-time">${node.time}</time><span class="timeline-dot"></span><article class="node-card" draggable="true" data-node="${node.uid}"><button class="drag-handle" aria-label="拖拽调整 ${escapeHtml(node.name)} 顺序">${icon("grip")}</button><div class="node-top"><div><h4 class="node-title">${escapeHtml(node.name)}${node.isSeasonal ? " · 时令" : ""}</h4><p class="node-area">${icon("pin")}${escapeHtml(node.area)} · ${transfer}</p></div><span class="node-price">${nodeCost(node) ? formatMoney(nodeCost(node)) : "免费"}</span></div><p class="node-description">${escapeHtml(node.description)}</p><div class="node-attachments">${attachmentChips(node)}</div><div class="node-actions"><button class="node-detail-button" data-open-node="${node.uid}">查看节点配套 ${icon("chevron")}</button><div class="node-order-actions"><button data-move="-1" data-uid="${node.uid}" ${index === 0 ? "disabled" : ""} aria-label="前移节点">↑</button><button data-move="1" data-uid="${node.uid}" ${index === day.nodes.length - 1 ? "disabled" : ""} aria-label="后移节点">↓</button></div></div></article></div>`;
    })
    .join("");
  $$("[data-open-node]").forEach((button) =>
    button.addEventListener("click", () =>
      openNodeDetail(button.dataset.openNode),
    ),
  );
  $$("[data-move]").forEach((button) =>
    button.addEventListener("click", () =>
      moveNode(button.dataset.uid, Number(button.dataset.move)),
    ),
  );
  setupTimelineDrag();
}

function moveNode(uid, direction) {
  const day = state.itinerary.days[state.selectedDay];
  const index = day.nodes.findIndex((node) => node.uid === uid);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= day.nodes.length) return;
  [day.nodes[index], day.nodes[target]] = [day.nodes[target], day.nodes[index]];
  routeChanged("节点顺序已调整，全部配套已同步");
}

function setupTimelineDrag() {
  $$(".node-card").forEach((card) => {
    card.addEventListener("dragstart", (event) => {
      state.draggingNode = card.dataset.node;
      card.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.dataset.node);
    });
    card.addEventListener("dragend", () => {
      state.draggingNode = null;
      $$(".node-card").forEach((item) =>
        item.classList.remove("dragging", "drag-over"),
      );
    });
    card.addEventListener("dragover", (event) => {
      event.preventDefault();
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () =>
      card.classList.remove("drag-over"),
    );
    card.addEventListener("drop", (event) => {
      event.preventDefault();
      const sourceUid =
        state.draggingNode || event.dataTransfer.getData("text/plain");
      const targetUid = card.dataset.node;
      if (!sourceUid || sourceUid === targetUid) return;
      const day = state.itinerary.days[state.selectedDay];
      const sourceIndex = day.nodes.findIndex((node) => node.uid === sourceUid);
      const targetIndex = day.nodes.findIndex((node) => node.uid === targetUid);
      const [source] = day.nodes.splice(sourceIndex, 1);
      day.nodes.splice(targetIndex, 0, source);
      routeChanged("主线顺序已更新，交通与预算已重算");
    });
  });
}

function renderAlternatives() {
  const day = state.itinerary.days[state.selectedDay];
  const excluded = day.nodes.flatMap((node) =>
    node.components
      .filter((component) => !component.included && component.optional)
      .map((component) => ({ node, component })),
  );
  $("#alternatives-content").innerHTML =
    [
      ...day.alternatives.map(
        (alternative) =>
          `<article class="alternative-card"><strong>${escapeHtml(alternative.name)}</strong><p>${escapeHtml(alternative.reason)}</p><button class="text-button" data-alternative="${alternative.id}">采用此备选并替换对应节点 →</button></article>`,
      ),
      ...excluded.map(
        ({ node, component }) =>
          `<article class="alternative-card"><strong>${escapeHtml(component.name)} · ${formatMoney(component.cost)}</strong><p>${escapeHtml(component.exclusionReason || "预算外备选")}，挂靠 ${escapeHtml(node.name)}，未计入主线。</p><button class="text-button" data-include="${escapeHtml(node.uid)}" data-component="${escapeHtml(component.name)}">纳入主线并重新核算 →</button></article>`,
      ),
    ].join("") || `<p class="fine-print">当天暂无备选项目。</p>`;
  $$("[data-alternative]").forEach((button) =>
    button.addEventListener("click", () =>
      useAlternative(button.dataset.alternative),
    ),
  );
  $$("[data-include]").forEach((button) =>
    button.addEventListener("click", () =>
      includeOptional(button.dataset.include, button.dataset.component),
    ),
  );
}

function useAlternative(id) {
  const day = state.itinerary.days[state.selectedDay];
  const alternative = day.alternatives.find((item) => item.id === id);
  if (!alternative) return;
  const targetIndex = clamp(alternative.targetIndex, 0, day.nodes.length - 1);
  const replacement = createNode(
    alternative.locationId,
    state.profile,
    state.selectedDay,
    targetIndex,
  );
  replacement.name = alternative.name;
  replacement.time = day.nodes[targetIndex].time;
  replacement.uid = day.nodes[targetIndex].uid;
  replacement.isAlternative = true;
  applyCostDelta(replacement, alternative.costDelta);
  day.nodes[targetIndex] = replacement;
  routeChanged(`已采用“${alternative.name}”，主线与预算同步更新`);
}

function includeOptional(uid, componentName) {
  const found = findNode(uid);
  const component = found?.node.components.find(
    (item) => item.name === componentName,
  );
  if (!component) return;
  const projected = state.itinerary.budget.total + component.cost;
  if (projected > state.profile.budgetAmount) {
    toast(
      state.profile.tone === "gentle"
        ? `再加入会超出预算 ${formatMoney(projected - state.profile.budgetAmount)}，先保留在备选会更从容。`
        : `无法纳入：预计超预算 ${formatMoney(projected - state.profile.budgetAmount)}。`,
    );
    return;
  }
  component.included = true;
  component.exclusionReason = "";
  routeChanged(`${componentName}已纳入主线并计入预算`);
}

function renderItinerary() {
  renderDayTabs();
  renderTimeline();
  renderAlternatives();
  renderCrowdNotice();
  $("#map-title").textContent =
    `${state.itinerary.days.length} 日连续轨迹 · ${allNodes().length} 节点`;
  $("#map-route-summary").textContent =
    `全程约 ${routeDistance(state.itinerary.days).toFixed(1)} km · 第 ${state.selectedDay + 1} 日高亮`;
}

function renderCrowdNotice() {
  const day = state.itinerary.days[state.selectedDay];
  const crowded = day.nodes.filter((node) => node.crowd >= 70);
  $("#crowd-notice").innerHTML = crowded.length
    ? `<strong>客流参考提醒：</strong>${crowded.map((node) => `${escapeHtml(node.name)} ${node.crowd}%`).join("、")}。可一键生成错峰主线；客流为演示参考，非实时数据。`
    : `<strong>当前日程较从容：</strong>节点客流参考均低于 70%。实际客流请以景区公告为准。`;
}

const MAP_BOUNDS = {
  minLng: 120.075,
  maxLng: 120.235,
  minLat: 30.195,
  maxLat: 30.34,
};
function project(coords) {
  const [lng, lat] = coords;
  return [
    70 +
      ((lng - MAP_BOUNDS.minLng) / (MAP_BOUNDS.maxLng - MAP_BOUNDS.minLng)) *
        620,
    560 -
      ((lat - MAP_BOUNDS.minLat) / (MAP_BOUNDS.maxLat - MAP_BOUNDS.minLat)) *
        500,
  ];
}
function unproject(x, y) {
  return [
    MAP_BOUNDS.minLng +
      ((x - 70) / 620) * (MAP_BOUNDS.maxLng - MAP_BOUNDS.minLng),
    MAP_BOUNDS.minLat +
      ((560 - y) / 500) * (MAP_BOUNDS.maxLat - MAP_BOUNDS.minLat),
  ];
}
function svgPoint(event) {
  const svg = $("#fallback-map");
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  return point.matrixTransform(svg.getScreenCTM().inverse());
}

function renderGreenwayServices() {
  const services = [
    { name: "补给点", icon: "plus" },
    { name: "单车停放点", icon: "bike" },
    { name: "休息驿站", icon: "clock" },
    { name: "卫生间", icon: "info" },
  ];
  const container = $("#greenway-services");
  container.hidden = !state.showGreenway;
  container.innerHTML = services
    .map(
      (service) => `<span>${icon(service.icon)}<em>${service.name}</em></span>`,
    )
    .join("");
}

function renderFallbackMap() {
  renderGreenwayServices();
  const points = [
    [105, 470],
    [155, 440],
    [215, 415],
    [265, 385],
    [305, 340],
  ]
    .map((point) => point.join(","))
    .join(" ");
  $("#greenway-layer").innerHTML = state.showGreenway
    ? `<polyline class="greenway-path" points="${points}"/><g><circle class="greenway-point" cx="155" cy="440" r="5"/><circle class="greenway-point" cx="215" cy="415" r="5"/><circle class="greenway-point" cx="265" cy="385" r="5"/><circle class="greenway-point" cx="305" cy="340" r="5"/></g>`
    : "";
  $("#heat-layer").innerHTML = state.showHeat
    ? allNodes()
        .map((node) => {
          const [x, y] = project(node.coords);
          return `<circle cx="${x}" cy="${y}" r="${25 + node.crowd * 0.45}" fill="url(#heat-gradient)"/>`;
        })
        .join("")
    : "";
  $("#heat-layer").hidden = !state.showHeat;
  $("#greenway-layer").hidden = !state.showGreenway;
  drawFallbackRoute(true);
}

function drawFallbackRoute(rebuild = false) {
  const nodes = allNodes();
  const points = nodes.map((node) => project(node.coords).join(",")).join(" ");
  $("#route-layer").innerHTML =
    `<polyline class="route-halo" points="${points}"/><polyline class="route-line" points="${points}"/>`;
  if (rebuild || $$(".route-node").length !== nodes.length) {
    let globalIndex = 0;
    $("#marker-layer").innerHTML = state.itinerary.days
      .map((day, dayIndex) =>
        day.nodes
          .map((node) => {
            globalIndex += 1;
            const [x, y] = project(node.coords);
            return `<g class="route-node ${dayIndex === state.selectedDay ? "active-day" : "muted"}" data-map-node="${node.uid}" transform="translate(${x} ${y})" role="button" tabindex="0" aria-label="第 ${dayIndex + 1} 日 ${escapeHtml(node.name)}，可拖拽"><circle r="13"/><text>${globalIndex}</text><text class="node-label" x="18" y="4">${escapeHtml(node.name)}</text></g>`;
          })
          .join(""),
      )
      .join("");
    setupMapDrag();
  } else {
    nodes.forEach((node) => {
      const [x, y] = project(node.coords);
      $(`[data-map-node="${node.uid}"]`)?.setAttribute(
        "transform",
        `translate(${x} ${y})`,
      );
    });
  }
}

function setupMapDrag() {
  $$(".route-node").forEach((marker) => {
    const select = () => {
      const found = findNode(marker.dataset.mapNode);
      if (!found) return;
      state.selectedDay = found.day.day - 1;
      renderItinerary();
      openNodeDetail(found.node.uid);
    };
    marker.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
    marker.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      marker.setPointerCapture(event.pointerId);
      let moved = false;
      const found = findNode(marker.dataset.mapNode);
      const move = (moveEvent) => {
        moved = true;
        const point = svgPoint(moveEvent);
        found.node.coords = unproject(
          clamp(point.x, 30, 730),
          clamp(point.y, 25, 585),
        );
        drawFallbackRoute();
      };
      const up = () => {
        marker.removeEventListener("pointermove", move);
        marker.removeEventListener("pointerup", up);
        if (moved) routeChanged("地图节点已微调，路线距离、推荐与预算已同步");
        else select();
      };
      marker.addEventListener("pointermove", move);
      marker.addEventListener("pointerup", up);
    });
  });
}

function currentVersions() {
  return state.versions[state.itinerary.id] || [];
}

function recordSnapshot(label) {
  state.versions[state.itinerary.id] = addSnapshot(
    currentVersions(),
    state.itinerary,
    state.profile,
    label,
  );
  $("#version-count").textContent = currentVersions().length;
}

function renderEvaluation() {
  const evaluation = evaluateItinerary(
    state.itinerary,
    state.profile,
    state.weather,
  );
  $("#evaluation-score").textContent = evaluation.overall;
  $("#evaluation-dimensions").innerHTML = evaluation.dimensions
    .map(
      (item) =>
        `<div class="dimension-item"><div class="dimension-label"><span>${item.label}</span><strong>${item.score}</strong></div><div class="dimension-track"><span style="width:${item.score}%"></span></div><small>${escapeHtml(item.detail)}</small></div>`,
    )
    .join("");
  $("#evaluation-conclusion").textContent = evaluation.conclusion;
  $("#version-count").textContent = currentVersions().length;
}

function renderReminders() {
  const reminders = buildReminders(
    state.itinerary,
    state.profile,
    state.weather,
  );
  $("#reminder-count").textContent = reminders.length;
  $("#reminder-list").innerHTML = reminders.length
    ? reminders
        .map((reminder) => {
          const time = new Date(reminder.remindAt).toLocaleString("zh-CN", {
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          });
          const iconName =
            reminder.type === "weather"
              ? "sun"
              : reminder.type === "limit"
                ? "info"
                : "bell";
          return `<article class="reminder-item ${reminder.level}"><span class="reminder-icon">${icon(iconName)}</span><div><strong>${escapeHtml(reminder.title)}</strong><p>${escapeHtml(reminder.detail)}</p><time>${time} 提醒</time></div></article>`;
        })
        .join("")
    : `<div class="empty-ledger">${icon("bell")}<p>当前路线没有需要预约的项目，也没有触发出行提醒。</p></div>`;
}

function renderAgent() {
  const container = $("#agent-messages");
  container.innerHTML = state.agentMessages
    .map((message) => {
      const action =
        message.action === "future-budget"
          ? `<div class="agent-message-actions"><button data-agent-future="${message.day}">微调后续路线</button><button data-agent-keep>保持当前路线</button></div>`
          : "";
      return `<div class="agent-message ${message.role}">${escapeHtml(message.text)}${action}</div>`;
    })
    .join("");
  $$("[data-agent-future]", container).forEach((button) => {
    button.addEventListener("click", () => {
      const dayIndex = Number(button.dataset.agentFuture);
      state.itinerary = trimFutureBudget(
        state.itinerary,
        state.profile,
        dayIndex,
      );
      routeChanged(state.itinerary.lastChange.summary);
      addAgentMessage(state.itinerary.lastChange.summary);
    });
  });
  $("[data-agent-keep]", container)?.addEventListener("click", () => {
    addAgentMessage(
      "已保持当前主线，不修改任何节点。你仍可以在节点详情中单独反馈。 ",
    );
  });
  container.scrollTop = container.scrollHeight;
}

function addAgentMessage(text, role = "assistant", action = null, day = 0) {
  state.agentMessages.push({ text, role, action, day });
  renderAgent();
}

function openAgent() {
  if (!state.agentMessages.length) {
    const evaluation = evaluateItinerary(
      state.itinerary,
      state.profile,
      state.weather,
    );
    state.agentMessages.push({
      role: "assistant",
      text: `${evaluation.conclusion} 你可以点击节点标签，或直接告诉我“第二天灵隐寺太累”。`,
    });
  }
  renderAgent();
  if (!$("#agent-dialog").open) $("#agent-dialog").showModal();
}

function applyFeedbackAt(dayIndex, nodeIndex, feedback) {
  const target = state.itinerary.days[dayIndex].nodes[nodeIndex];
  addAgentMessage(`${target.name}：${FEEDBACK_META[feedback].label}`, "user");
  state.itinerary = applyLocalFeedback(
    state.itinerary,
    state.profile,
    dayIndex,
    nodeIndex,
    feedback,
  );
  routeChanged(state.itinerary.lastChange.summary);
  addAgentMessage(
    `${state.itinerary.lastChange.summary}。已自动保存为新版本。`,
  );
  openAgent();
}

function handleNodeFeedback(uid, feedback) {
  const dayIndex = state.itinerary.days.findIndex((day) =>
    day.nodes.some((node) => node.uid === uid),
  );
  const nodeIndex =
    state.itinerary.days[dayIndex]?.nodes.findIndex(
      (node) => node.uid === uid,
    ) ?? -1;
  if (dayIndex < 0 || nodeIndex < 0) return;
  $("#node-dialog").close();
  applyFeedbackAt(dayIndex, nodeIndex, feedback);
}

function executeAgentCommand(text) {
  const command = parseAgentCommand(text, {
    itinerary: state.itinerary,
    selectedDay: state.selectedDay,
    selectedNodeUid: state.selectedNodeId,
  });
  if (command.kind === "feedback") {
    applyFeedbackAt(command.dayIndex, command.nodeIndex, command.feedback);
    return;
  }
  addAgentMessage(text, "user");
  if (command.kind === "unclear") {
    addAgentMessage(command.question);
    return;
  }
  if (command.kind === "off-peak") {
    applyOffPeak(state.itinerary);
    routeChanged(COPY[state.profile.tone].offPeak);
    addAgentMessage(COPY[state.profile.tone].offPeak);
    return;
  }
  if (command.kind === "future-budget") {
    state.itinerary = trimFutureBudget(
      state.itinerary,
      state.profile,
      command.dayIndex,
    );
    routeChanged(state.itinerary.lastChange.summary);
    addAgentMessage(state.itinerary.lastChange.summary);
  }
}

function previewVersion(versionId) {
  const version = currentVersions().find((item) => item.id === versionId);
  if (!version) return;
  const difference = compareWithVersion(state.itinerary, version);
  const signed = (value) => `${value > 0 ? "+" : ""}${value}`;
  $("#version-compare").innerHTML =
    `<h3>当前路线相对“${escapeHtml(version.label)}”</h3><div class="compare-metrics"><div><strong>${signed(difference.budgetDelta)} 元</strong><span>预算差异</span></div><div><strong>${signed(difference.distanceDelta)} km</strong><span>距离差异</span></div><div><strong>${signed(difference.nodeDelta)}</strong><span>节点差异</span></div></div><div class="compare-route"><p>当前新增：${escapeHtml(difference.added.join("、") || "无")}</p><p>当前移除：${escapeHtml(difference.removed.join("、") || "无")}</p><p>历史版本预算 ${formatMoney(version.budgetTotal)} · ${version.nodeCount} 个节点 · ${version.distance} km</p></div>`;
}

function renderVersions() {
  const versions = [...currentVersions()].reverse();
  const signature = routeFingerprint(state.itinerary, state.profile);
  $("#version-list").innerHTML = versions
    .map((version, index) => {
      const current = version.signature === signature;
      return `<article class="version-item ${current ? "current" : ""}"><div class="version-item-head"><strong>V${versions.length - index} · ${escapeHtml(version.label)}</strong><time>${new Date(version.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</time></div><p>${formatMoney(version.budgetTotal)} · ${version.distance} km · ${version.nodeCount} 节点${current ? " · 当前版本" : ""}</p><div class="version-item-actions"><button class="text-button" data-preview-version="${version.id}">对比差异</button><button class="text-button" data-switch-version="${version.id}" ${current ? "disabled" : ""}>切换到此版本</button></div></article>`;
    })
    .join("");
  $$("[data-preview-version]").forEach((button) => {
    button.addEventListener("click", () =>
      previewVersion(button.dataset.previewVersion),
    );
  });
  $$("[data-switch-version]").forEach((button) => {
    button.addEventListener("click", () => {
      const version = currentVersions().find(
        (item) => item.id === button.dataset.switchVersion,
      );
      if (!version) return;
      state.itinerary = deepClone(version.itinerary);
      refreshBudget(state.itinerary, state.profile);
      saveState();
      renderAll();
      $("#version-dialog").close();
      addAgentMessage(
        `已切换到“${version.label}”。路线、推荐、地图和预算均已恢复。`,
      );
      toast("历史版本已恢复，未新增重复快照");
    });
  });
  if (versions[0]) previewVersion(versions[0].id);
}

function exportItineraryPdf() {
  const daysHtml = state.itinerary.days
    .map(
      (day, dayIndex) =>
        `<section class="print-day"><h2>DAY ${day.day} · ${formatDate(dayDate(dayIndex).toISOString().slice(0, 10))} · ${escapeHtml(day.title)}</h2><table class="print-table"><thead><tr><th>时间</th><th>地点</th><th>片区</th><th>停留</th><th>主线费用</th></tr></thead><tbody>${day.nodes.map((node) => `<tr><td>${node.time}</td><td>${escapeHtml(node.name)}</td><td>${escapeHtml(node.area)}</td><td>${node.duration} 分钟</td><td>${formatMoney(nodeCost(node))}</td></tr>`).join("")}</tbody></table></section>`,
    )
    .join("");
  const budgetRows = Object.entries(CATEGORY_META)
    .map(
      ([key, meta]) =>
        `<tr><td>${meta.label}</td><td>${formatMoney(state.itinerary.budget.categories[key])}</td></tr>`,
    )
    .join("");
  const points = allNodes()
    .map(
      (node, index) =>
        `${index + 1}. ${escapeHtml(node.name)}（${escapeHtml(node.area)}）`,
    )
    .join("<br>");
  $("#print-itinerary").innerHTML =
    `<header class="print-cover"><h1>栖杭 · 杭州 ${state.itinerary.days.length} 日主线行程单</h1><p>${state.profile.startDate} 出发 · ${state.profile.origin} 至杭州 · ${state.profile.party === "single" ? "单人独行" : `${state.profile.partySize} 人同行`}</p><p>综合评分 ${evaluateItinerary(state.itinerary, state.profile, state.weather).overall}/100 · 主线 ${state.itinerary.budget.distance} km</p></header>${daysHtml}<section class="print-day"><h2>预算表</h2><table class="print-table"><tbody>${budgetRows}<tr><th>预计总支出</th><th>${formatMoney(state.itinerary.budget.total)}</th></tr><tr><th>预算上限</th><th>${formatMoney(state.profile.budgetAmount)}</th></tr></tbody></table></section><section class="print-day"><h2>打卡点位清单</h2><div class="print-points">${points}</div></section><footer class="print-footer">价格与开放信息为规划参考，请以官方当日公告为准。导出自栖杭智慧文旅看板。</footer>`;
  const originalTitle = document.title;
  document.title = `栖杭-${state.profile.startDate}-行程单`;
  window.print();
  document.title = originalTitle;
}

function handleExpenseInsight(expense) {
  const analysis = analyzeLargeExpense(
    expense,
    currentExpenses(),
    state.profile,
  );
  if (!analysis.isLarge) return;
  addAgentMessage(
    analysis.suggestion,
    "assistant",
    "future-budget",
    expense.day,
  );
  openAgent();
}

function routeChanged(message) {
  refreshBudget(state.itinerary, state.profile);
  recordSnapshot(message);
  $("#sync-status").textContent = "正在同步…";
  saveState();
  renderHero();
  renderItinerary();
  renderBudget();
  renderLedger();
  renderEvaluation();
  renderReminders();
  renderAmapRoute();
  requestAnimationFrame(() => {
    $("#sync-status").textContent = COPY[state.profile.tone].synced;
  });
  toast(message);
}

async function loadLocalAmapConfig() {
  try {
    const localModule = await import("./config.local.js");
    runtimeConfig.amap = {
      ...runtimeConfig.amap,
      ...localModule.AMAP_CONFIG,
    };
  } catch {
    // 未创建本地配置时使用公开的空配置和示意地图。
  }
}

function loadAmap() {
  const config = runtimeConfig.amap;
  if (!config.key || !config.securityJsCode) {
    $("#map-mode").textContent = config.key
      ? "待补全高德安全密钥"
      : "可拖拽示意地图";
    $("#map-mode").title =
      "在 config.local.js 配置高德 Key 与安全密钥后自动切换实景地图";
    return;
  }
  window._AMapSecurityConfig = { securityJsCode: config.securityJsCode };
  const script = document.createElement("script");
  script.src = `${APP_CONFIG.amapEndpoint}?v=2.0&key=${encodeURIComponent(config.key)}`;
  script.async = true;
  const timeout = setTimeout(() => {
    script.remove();
    toast("高德地图加载超时，已保留可拖拽示意地图。");
  }, 10000);
  script.onload = () => {
    clearTimeout(timeout);
    try {
      state.map = new AMap.Map("amap-container", {
        zoom: 11,
        center: [120.155, 30.265],
        mapStyle:
          state.profile.tone === "gentle"
            ? "amap://styles/whitesmoke"
            : "amap://styles/light",
        resizeEnable: true,
      });
      state.amapReady = true;
      $("#amap-container").hidden = false;
      $("#fallback-map").hidden = true;
      $("#map-mode").textContent = "高德实景地图";
      renderAmapRoute();
    } catch {
      toast("高德地图初始化失败，已保留示意地图。请核对密钥与域名白名单。");
    }
  };
  script.onerror = () => {
    clearTimeout(timeout);
    toast("高德地图暂不可用，示意地图仍可完成全部路线操作。");
  };
  document.head.append(script);
}

function renderAmapRoute() {
  if (!state.amapReady || !state.map || !window.AMap) return;
  renderGreenwayServices();
  state.map.clearMap();
  const nodes = allNodes();
  const path = nodes.map((node) => node.coords);
  state.map.add(
    new AMap.Polyline({
      path,
      strokeColor: state.profile.tone === "gentle" ? "#668a80" : "#176b72",
      strokeWeight: 5,
      strokeOpacity: 0.9,
      lineJoin: "round",
      showDir: true,
    }),
  );
  nodes.forEach((node, index) => {
    const marker = new AMap.Marker({
      position: node.coords,
      draggable: true,
      title: `${node.name}，可拖拽`,
      content: `<div style="width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:#fff;color:#385d53;border:2px solid #668a80;box-shadow:0 3px 10px #0002;font:12px sans-serif">${index + 1}</div>`,
    });
    marker.on("dragend", (event) => {
      const position = event.lnglat;
      node.coords = [position.lng, position.lat];
      routeChanged("高德节点已调整，配套推荐与预算已同步");
    });
    marker.on("click", () => {
      const found = findNode(node.uid);
      state.selectedDay = found.day.day - 1;
      renderItinerary();
      openNodeDetail(node.uid);
    });
    state.map.add(marker);
    if (state.showHeat)
      state.map.add(
        new AMap.Circle({
          center: node.coords,
          radius: 180 + node.crowd * 4,
          fillColor: "#d58a72",
          fillOpacity: 0.12 + node.crowd / 700,
          strokeOpacity: 0,
        }),
      );
  });
  if (state.showGreenway) {
    const greenway = [
      [120.149, 30.236],
      [120.153, 30.242],
      [120.158, 30.248],
      [120.16, 30.255],
    ];
    state.map.add(
      new AMap.Polyline({
        path: greenway,
        strokeColor: "#7b9b73",
        strokeWeight: 3,
        strokeStyle: "dashed",
      }),
    );
    ["补给点", "单车停放点", "休息驿站", "卫生间"].forEach((name, index) =>
      state.map.add(
        new AMap.Marker({
          position: greenway[index],
          title: name,
          content: `<span class="amap-greenway-point">${["补", "停", "驿", "厕"][index]}</span>`,
        }),
      ),
    );
  }
}

function renderBudget() {
  const budget = state.itinerary.budget;
  $("#budget-tier").value = state.profile.budgetTier;
  $("#budget-cap").value = budget.cap;
  $("#donut-total").textContent = formatMoney(budget.total);
  $("#donut-remaining").textContent =
    budget.remaining >= 0
      ? `余量 ${formatMoney(budget.remaining)}`
      : `超出 ${formatMoney(-budget.remaining)}`;
  $("#budget-cap-text").textContent = formatMoney(budget.cap);
  const percentage = Math.min(100, Math.max(0, budget.ratio * 100));
  $("#budget-progress-bar").style.width = `${percentage}%`;
  const warning = budget.ratio >= 0.85;
  $("#budget-status").textContent =
    budget.ratio > 1 ? "超出预算" : warning ? "临近上限" : "预算充足";
  $("#budget-status").classList.toggle("warning", warning);
  $("#budget-explain").textContent =
    state.profile.tone === "gentle"
      ? `这条主线已使用预算的 ${Math.round(budget.ratio * 100)}%。${warning ? "可以看看备选里的免费漫步与平价餐饮，让旅途留些余地。" : "已为临时起意的小体验留出空间。"}`
      : `预算执行率 ${Math.round(budget.ratio * 100)}%，主线距离 ${budget.distance} km。${warning ? "建议启用平价替代，暂停新增付费项目。" : "当前未触发预算预警。"}`;
  let start = 0;
  const segments = [];
  Object.entries(budget.categories).forEach(([key, value]) => {
    if (value <= 0) return;
    const end = start + (value / Math.max(1, budget.total)) * 360;
    segments.push(`${CATEGORY_META[key].color} ${start}deg ${end}deg`);
    start = end;
  });
  $("#budget-donut").style.background = segments.length
    ? `conic-gradient(${segments.join(",")})`
    : "var(--accent-soft)";
  $("#budget-legend").innerHTML = Object.entries(CATEGORY_META)
    .map(
      ([key, meta]) =>
        `<div class="legend-item"><i class="legend-color" style="background:${meta.color}"></i><span>${meta.label}</span><strong>${formatMoney(budget.categories[key])}</strong></div>`,
    )
    .join("");
  const max = Math.max(...Object.values(budget.categories), 1);
  $("#category-bars").innerHTML = Object.entries(CATEGORY_META)
    .map(
      ([key, meta]) =>
        `<div><div class="category-bar-label"><span>${meta.label}</span><span>${formatMoney(budget.categories[key])}</span></div><div class="category-bar-track"><span style="width:${(budget.categories[key] / max) * 100}%;background:${meta.color}"></span></div></div>`,
    )
    .join("");
  const expensesTotal = currentExpenses().reduce(
    (sum, item) => sum + Number(item.amount),
    0,
  );
  const ledgerWarning = expensesTotal / budget.cap >= 0.85;
  $("#budget-notice").innerHTML =
    `${icon("info")}<span>${ledgerWarning ? `实际记账已达预算 ${Math.round((expensesTotal / budget.cap) * 100)}%。${state.profile.tone === "gentle" ? "别担心，可优先选择主线中的免费节点与本地小吃。" : "预警：暂停非必要消费，切换免费节点与平价餐饮。"}` : `最低基准 ${formatMoney(budget.baseline)} 起，采用青旅、本地小吃与骑行标准；非遗、游船和低空项目均已绑定当前主线。`}</span>`;
}

function renderLedger() {
  const expenses = currentExpenses();
  const settlement = calculateSettlement(expenses, people());
  $("#ledger-total").textContent = `已支出 ${formatMoney(settlement.total)}`;
  $("#ledger-average").textContent =
    state.profile.party === "single"
      ? `${expenses.length} 笔记录`
      : `${people().length} 人 · 人均 ${formatMoney(settlement.share)}`;
  $("#expense-list").innerHTML = expenses.length
    ? expenses
        .map((expense) => {
          const day =
            state.itinerary.days[expense.day] || state.itinerary.days[0];
          return `<div class="expense-row"><time>DAY ${expense.day + 1}</time><div><strong>${escapeHtml(expense.note)}</strong><small>${CATEGORY_META[expense.category]?.label || "其他"} · ${escapeHtml(day.title)}</small></div><span class="expense-payer">${escapeHtml(expense.payer)}</span><strong class="amount">${formatMoney(expense.amount)}</strong><button class="delete-expense" data-delete-expense="${expense.id}" aria-label="删除 ${escapeHtml(expense.note)}">×</button></div>`;
        })
        .join("")
    : `<div class="empty-ledger">${icon("wallet")}<p>还没有账目。旅途中点击“记一笔”，按天归档并自动计算分摊。</p></div>`;
  $("#settlement-card").innerHTML =
    `<h3>${state.profile.party === "single" ? "支出概览" : "同行分摊"}</h3>${settlement.balances.map((balance) => `<div class="balance-row"><div><strong>${escapeHtml(balance.person)}</strong><span class="${balance.balance >= 0 ? "balance-positive" : "balance-negative"}">${state.profile.party === "single" ? formatMoney(balance.paid) : `${balance.balance >= 0 ? "应收" : "应付"} ${formatMoney(Math.abs(balance.balance))}`}</span></div><small>已付 ${formatMoney(balance.paid)} · 应摊 ${formatMoney(balance.share)}</small></div>`).join("")}`;
  $$("[data-delete-expense]").forEach((button) =>
    button.addEventListener("click", () => {
      state.ledgers[state.itinerary.id] = currentExpenses().filter(
        (item) => item.id !== button.dataset.deleteExpense,
      );
      saveState();
      renderLedger();
      renderBudget();
      toast("账目已删除，分摊金额已更新");
    }),
  );
}

function openExpense() {
  $("#expense-payer").innerHTML = people()
    .map((person) => `<option>${escapeHtml(person)}</option>`)
    .join("");
  $("#expense-day").innerHTML = state.itinerary.days
    .map(
      (day, index) =>
        `<option value="${index}" ${index === state.selectedDay ? "selected" : ""}>DAY ${day.day} · ${escapeHtml(day.area)}</option>`,
    )
    .join("");
  $("#split-hint").textContent =
    state.profile.party === "single"
      ? "单人模式：账目按天归类并汇总总支出。"
      : `${people().length} 人平均分摊；保存后自动更新每人应付、已付与应收。`;
  $("#expense-form").reset();
  $("#expense-dialog").showModal();
}

function renderAgencies() {
  const visible = state.profile.intent === "group";
  $("#agency-section").hidden = !visible;
  if (!visible) return;
  $("#agency-grid").innerHTML = AGENCIES.map(
    (agency) =>
      `<article class="agency-card"><h3>${agency.name}</h3><p>${agency.match}</p><strong>${agency.action}</strong></article>`,
  ).join("");
}

function openNodeDetail(uid) {
  const found = findNode(uid);
  if (!found) return;
  const { node, day } = found;
  state.selectedNodeId = uid;
  const dayIndex = day.day - 1;
  const sun = calculateSunTimes(dayDate(dayIndex));
  const season = SEASONS[state.profile.season];
  const services = [];
  services.push(
    `<section class="service-card"><div class="service-title">${icon("camera")}光影出片助手</div><p>${escapeHtml(node.photo)}</p><small>日出 ${sun.sunrise} · 黄金 ${sun.golden} · 日落 ${sun.sunset} · 蓝调 ${sun.blue}<br>滤镜：${escapeHtml(node.filter)}<br>旅途 BGM：${escapeHtml(node.bgm)}</small></section>`,
  );
  services.push(
    `<section class="service-card"><div class="service-title">${icon("shirt")}杭式穿搭</div><p><strong>${escapeHtml(node.outfit.style)}</strong><br>${escapeHtml(node.outfit.detail)}</p><small>${escapeHtml(node.outfit.low)}<br>${escapeHtml(node.outfit.high)}<br>${escapeHtml(node.outfit.rental)}</small></section>`,
  );
  services.push(
    `<section class="service-card"><div class="service-title">${icon("pin")}本节点餐宿</div><p>${escapeHtml(node.food)}</p><small>${escapeHtml(node.hotel)}</small></section>`,
  );
  services.push(
    `<section class="service-card"><div class="service-title">${icon("leaf")}时令与节奏</div><p>${season.title}：${season.window}。${season.tip}</p><small>${escapeHtml(node.socialTip)}</small></section>`,
  );
  if (node.experience) {
    const component = node.components.find(
      (item) => item.name === node.experience.name,
    );
    services.push(
      `<section class="service-card wide"><div class="service-title">${icon("leaf")}非遗体验 · ${escapeHtml(node.experience.name)}</div><p>体验 ${node.experience.duration} · 参考 ${formatMoney(node.experience.price)} · ${escapeHtml(node.experience.reservation)}</p><small>${component?.included ? "已纳入当前主线，并自动计入预算。" : "当前位于弹性备选栏，未计入主线预算。"}</small></section>`,
    );
  }
  if (node.boat)
    services.push(
      `<section class="service-card wide"><div class="service-title">${icon("route")}西湖游船优选</div><p>${escapeHtml(node.boat.types)}。${escapeHtml(node.boat.queue)}</p><small>推荐座位：${escapeHtml(node.boat.seat)}</small></section>`,
    );
  if (node.lowAltitude) {
    const component = node.components.find(
      (item) => item.category === "lowAltitude",
    );
    services.push(
      `<section class="service-card wide"><div class="service-title">${icon("compass")}低空文旅 · ${escapeHtml(node.lowAltitude.name)}</div><p>${node.lowAltitude.duration} · 参考 ${formatMoney(node.lowAltitude.price)}。${escapeHtml(node.lowAltitude.window)}</p><small>${escapeHtml(node.lowAltitude.reservation)}<br>${component?.included ? "已纳入当前日期时段与预算。" : "仅在备选栏，当前不计入预算。"}</small></section>`,
    );
  }
  if (node.sound)
    services.push(
      `<section class="service-card wide"><div class="service-title">${icon("music")}城市声景 · ${escapeHtml(node.soundName)}</div><p>在当前景点节点内试听，不另建打卡清单。为无外部音频依赖的声景模拟。</p><button class="sound-button" data-sound="${node.sound}">▶ 试听 8 秒</button></section>`,
    );
  $("#node-detail").innerHTML =
    `<div class="node-detail-header"><p class="section-index">DAY ${day.day} · ${node.time}</p><h2 id="node-dialog-title">${escapeHtml(node.name)}</h2><p>${escapeHtml(node.description)}</p></div><div class="node-facts"><span>${icon("clock")} ${node.duration} 分钟</span><span>客流参考 ${node.crowd}%</span><span>主线费用 ${formatMoney(nodeCost(node))}</span></div><div class="node-services">${services.join("")}</div><section class="feedback-panel"><span>只反馈这个节点，智能体不会重制此前合理行程</span><div class="feedback-buttons">${Object.entries(
      FEEDBACK_META,
    )
      .map(
        ([key, meta]) =>
          `<button data-local-feedback="${key}">${meta.label}</button>`,
      )
      .join(
        "",
      )}</div><p class="feedback-note">调整后自动保存版本快照，可随时回看或恢复。</p></section>`;
  $("[data-sound]")?.addEventListener("click", (event) =>
    playSoundscape(node.sound, event.currentTarget),
  );
  $$("[data-local-feedback]", $("#node-detail")).forEach((button) => {
    button.addEventListener("click", () => {
      handleNodeFeedback(uid, button.dataset.localFeedback);
    });
  });
  $("#node-dialog").showModal();
}

function playSoundscape(type, button) {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) {
      toast("当前浏览器不支持声景试听。");
      return;
    }
    state.audioContext ||= new AudioContext();
    const context = state.audioContext;
    const now = context.currentTime;
    const master = context.createGain();
    master.gain.setValueAtTime(0.18, now);
    master.gain.exponentialRampToValueAtTime(0.001, now + 8);
    master.connect(context.destination);
    if (type === "bell") {
      [196, 392, 523].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.7 / (index + 1), now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 7.8);
        oscillator.connect(gain).connect(master);
        oscillator.start(now);
        oscillator.stop(now + 8);
      });
    } else {
      const length = context.sampleRate * 8;
      const buffer = context.createBuffer(1, length, context.sampleRate);
      const channel = buffer.getChannelData(0);
      let last = 0;
      for (let index = 0; index < length; index += 1) {
        last = (last + Math.random() * 0.04 - 0.02) / 1.02;
        channel[index] = last * 3;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const filter = context.createBiquadFilter();
      filter.type = type === "tide" ? "lowpass" : "bandpass";
      filter.frequency.value = type === "tide" ? 500 : 1000;
      source.connect(filter).connect(master);
      source.start(now);
    }
    button.textContent = "正在试听 · 8 秒";
    button.disabled = true;
    setTimeout(() => {
      button.textContent = "▶ 再次试听";
      button.disabled = false;
    }, 8000);
  } catch {
    toast("声景暂时无法播放，请检查浏览器声音权限。");
  }
}

async function loadWeather() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(`${state.profile.startDate}T00:00:00`);
  const diff = Math.round((start - today) / 86400000);
  if (diff < 0 || diff > 7) {
    state.weather = null;
    $("#weather-summary").textContent =
      `${SEASONS[state.profile.season].title} · 非近 7 日，展示季节参考`;
    return;
  }
  $("#weather-summary").textContent = "正在读取杭州实时天气…";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const parameters = new URLSearchParams({
      latitude: "30.2741",
      longitude: "120.1551",
      daily:
        "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
      timezone: "Asia/Shanghai",
      forecast_days: "8",
    });
    const response = await fetch(
      `${APP_CONFIG.weatherEndpoint}?${parameters}`,
      { signal: controller.signal },
    );
    if (!response.ok) throw new Error("weather");
    const data = await response.json();
    const index = data.daily.time.indexOf(state.profile.startDate);
    if (index < 0) throw new Error("date");
    state.weather = {
      max: data.daily.temperature_2m_max[index],
      min: data.daily.temperature_2m_min[index],
      code: data.daily.weather_code[index],
      rain: data.daily.precipitation_probability_max[index],
    };
    $("#weather-temperature").textContent = `${Math.round(state.weather.max)}°`;
    $("#weather-summary").textContent =
      `${WEATHER_CODES[state.weather.code] || "天气变化"} · ${Math.round(state.weather.min)}—${Math.round(state.weather.max)}°C · 降水 ${state.weather.rain}%`;
    if (
      state.weather.rain >= 60 ||
      state.weather.max >= 35 ||
      state.weather.code >= 95
    ) {
      toast(
        state.profile.tone === "gentle"
          ? "出发日天气有些任性，雨天备选已在对应日程下等你。"
          : `天气预警：降水概率 ${state.weather.rain}%，请启用对应日备选。`,
      );
      $("#alternatives-toggle").classList.add("weather-alert");
    }
  } catch {
    $("#weather-temperature").textContent = "—°";
    $("#weather-summary").textContent = "天气服务暂不可用 · 季节参考已保留";
  } finally {
    clearTimeout(timer);
    renderEvaluation();
    renderReminders();
  }
}

function openPostcard() {
  const nodes = allNodes();
  $("#postcard-season").textContent =
    `${SEASONS[state.profile.season].label}日 · 杭州`;
  $("#postcard-headline").innerHTML = COPY[state.profile.tone].postcard;
  $("#postcard-route").innerHTML = nodes
    .map((node) => `<span>${escapeHtml(node.name)}</span>`)
    .join("");
  $("#postcard-stats").innerHTML =
    `<div><strong>${state.itinerary.days.length}</strong>日主线</div><div><strong>${nodes.length}</strong>个节点</div><div><strong>${state.itinerary.budget.distance}</strong>公里</div>`;
  $("#postcard-date").textContent =
    `${state.profile.startDate} · ${state.profile.origin}出发`;
  $("#postcard-dialog").showModal();
}

function drawPostcardCanvas() {
  const canvas = $("#postcard-canvas");
  const context = canvas.getContext("2d");
  const gentle = state.profile.tone === "gentle";
  context.fillStyle = gentle ? "#f4f0e5" : "#f7f9f9";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = gentle ? "#668a80" : "#176b72";
  context.lineWidth = 2;
  context.strokeRect(65, 65, 1070, 1370);
  context.fillStyle = gentle ? "#38584d" : "#153e45";
  context.font = "28px sans-serif";
  context.fillText("栖杭 · HANGZHOU JOURNEY", 120, 150);
  context.font = "24px sans-serif";
  context.fillText(
    `${SEASONS[state.profile.season].label}日 · ${state.profile.startDate}`,
    120,
    230,
  );
  context.font = "64px serif";
  const lines = gentle
    ? ["山水有相逢，", "此程正从容。"]
    : ["路线已归档，", "杭州已抵达。"];
  context.fillText(lines[0], 120, 370);
  context.fillText(lines[1], 120, 465);
  const nodes = allNodes();
  context.strokeStyle = gentle ? "#8ba69b" : "#176b72";
  context.lineWidth = 4;
  context.beginPath();
  nodes.forEach((node, index) => {
    const x = 150 + (index % 5) * 205;
    const y = 640 + Math.floor(index / 5) * 230;
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.stroke();
  context.font = "22px sans-serif";
  nodes.forEach((node, index) => {
    const x = 150 + (index % 5) * 205;
    const y = 640 + Math.floor(index / 5) * 230;
    context.fillStyle = gentle ? "#f4f0e5" : "#f7f9f9";
    context.beginPath();
    context.arc(x, y, 18, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.fillStyle = gentle ? "#38584d" : "#153e45";
    context.fillText(node.name, x - 35, y + 62);
  });
  context.font = "28px sans-serif";
  context.fillText(
    `${state.itinerary.days.length} 日  /  ${nodes.length} 节点  /  ${state.itinerary.budget.distance} km`,
    120,
    1260,
  );
  context.font = "22px sans-serif";
  context.fillText(`${state.profile.origin}出发 · 价格为规划参考`, 120, 1340);
  return canvas;
}

function downloadPostcard() {
  drawPostcardCanvas().toBlob((blob) => {
    if (!blob) {
      toast("图片生成失败，请稍后重试。");
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `栖杭-${state.profile.startDate}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("旅行明信片已生成");
  }, "image/png");
}

async function sharePostcard() {
  const text = `我的杭州 ${state.itinerary.days.length} 日主线：${allNodes()
    .map((node) => node.name)
    .join(" → ")}`;
  try {
    if (navigator.share)
      await navigator.share({ title: "栖杭 · 我的杭州主线", text });
    else if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      toast("路线分享文案已复制");
    } else toast("当前浏览器不支持系统分享，可使用保存图片分享。 ");
  } catch (error) {
    if (error.name !== "AbortError") toast("分享未完成，可保存图片后分享。");
  }
}

function updateBudgetPreviews() {
  const form = new FormData($("#survey-form"));
  const previewProfile = {
    ...state.profile,
    origin: form.get("origin") || "上海",
    days: Number(form.get("days")) || 3,
  };
  const presets = getBudgetPresets(previewProfile);
  $$("[data-budget-preview]").forEach((element) => {
    element.textContent = `约 ${formatMoney(presets[element.dataset.budgetPreview])}`;
  });
  $("#budget-baseline").textContent =
    `${previewProfile.origin}出发，${previewProfile.days} 日最低基础预算约 ${formatMoney(presets.low)}：往返交通 + 青旅 + 小吃街均价 + 城市骑行。`;
}

function fillSurvey() {
  const form = $("#survey-form");
  Object.entries(state.profile).forEach(([key, value]) => {
    const field = form.elements[key];
    if (!field) return;
    if (field instanceof RadioNodeList) field.value = String(value);
    else field.value = value;
  });
  $("#companion-field").hidden = state.profile.party !== "friends";
  form.elements.partySize.disabled = state.profile.party !== "friends";
  updateBudgetPreviews();
}

function setSurveyStep(step) {
  state.surveyStep = clamp(step, 0, 2);
  $$(".survey-step").forEach((element, index) => {
    element.hidden = index !== state.surveyStep;
  });
  $("#survey-progress-bar").style.width =
    `${((state.surveyStep + 1) / 3) * 100}%`;
  $("#survey-step-count").textContent = `${state.surveyStep + 1} / 3`;
  $("#survey-prev").hidden = state.surveyStep === 0;
  $("#survey-next").hidden = state.surveyStep === 2;
  $("#survey-submit").hidden = state.surveyStep !== 2;
  $(".survey-dialog").scrollTop = 0;
}

function openSurvey() {
  fillSurvey();
  $("#close-survey").hidden = false;
  setSurveyStep(0);
  $("#survey-dialog").showModal();
}

function submitSurvey(event) {
  event.preventDefault();
  if (!$("#survey-form").reportValidity()) return;
  const data = new FormData(event.currentTarget);
  const nextProfile = {
    origin: data.get("origin"),
    startDate: data.get("startDate"),
    tone: data.get("tone"),
    personality: data.get("personality"),
    interest: data.get("interest"),
    party: data.get("party"),
    partySize:
      data.get("party") === "friends"
        ? clamp(Number(data.get("partySize")), 2, 6)
        : 1,
    days: Number(data.get("days")),
    season: data.get("season"),
    intent: data.get("intent"),
    budgetTier: data.get("budgetTier"),
  };
  nextProfile.budgetAmount =
    getBudgetPresets(nextProfile)[nextProfile.budgetTier];
  Object.assign(state.profile, nextProfile);
  state.itinerary = buildItinerary(state.profile);
  state.selectedDay = 0;
  state.selectedNodeId = null;
  state.weather = null;
  state.agentMessages = [];
  recordSnapshot("重新定制主线");
  saveState();
  $("#survey-dialog").close();
  renderAll();
  loadWeather();
  toast(
    state.profile.tone === "gentle"
      ? "你的杭州主线已经准备好了，慢慢看，不必着急。"
      : `已生成 ${state.profile.days} 日唯一主线：${allNodes().length} 节点，预算 ${formatMoney(state.itinerary.budget.total)}。`,
  );
  $("#itinerary").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderAll() {
  applyTone();
  renderHero();
  renderItinerary();
  renderFallbackMap();
  renderBudget();
  renderLedger();
  renderAgencies();
  renderEvaluation();
  renderReminders();
  renderAgent();
  $("#sync-status").textContent = COPY[state.profile.tone].synced;
  if (state.amapReady) renderAmapRoute();
}

function bindEvents() {
  $$("[data-scroll]").forEach((button) =>
    button.addEventListener("click", () =>
      $(`#${button.dataset.scroll}`).scrollIntoView({ behavior: "smooth" }),
    ),
  );
  $("#tone-switch").addEventListener("click", () => {
    state.profile.tone =
      state.profile.tone === "gentle" ? "rational" : "gentle";
    saveState();
    renderAll();
    toast(`已切换为${COPY[state.profile.tone].label}模式`);
  });
  $("#edit-profile").addEventListener("click", openSurvey);
  $("#hero-edit").addEventListener("click", openSurvey);
  $("#survey-next").addEventListener("click", () =>
    setSurveyStep(state.surveyStep + 1),
  );
  $("#survey-prev").addEventListener("click", () =>
    setSurveyStep(state.surveyStep - 1),
  );
  $("#survey-form").addEventListener("submit", submitSurvey);
  $("#survey-form").addEventListener("change", updateBudgetPreviews);
  $("#survey-party").addEventListener("change", (event) => {
    const isSingle = event.target.value !== "friends";
    $("#companion-field").hidden = isSingle;
    $("#survey-form").elements.partySize.disabled = isSingle;
  });
  $("#close-survey").addEventListener("click", () =>
    $("#survey-dialog").close(),
  );
  $("#alternatives-toggle").addEventListener("click", (event) => {
    const expanded =
      event.currentTarget.getAttribute("aria-expanded") === "true";
    event.currentTarget.setAttribute("aria-expanded", String(!expanded));
    $("#alternatives-content").hidden = expanded;
  });
  $("#heat-toggle").addEventListener("click", (event) => {
    state.showHeat = !state.showHeat;
    event.currentTarget.setAttribute("aria-pressed", String(state.showHeat));
    renderFallbackMap();
    renderAmapRoute();
  });
  $("#greenway-toggle").addEventListener("click", (event) => {
    state.showGreenway = !state.showGreenway;
    event.currentTarget.setAttribute(
      "aria-pressed",
      String(state.showGreenway),
    );
    renderFallbackMap();
    renderAmapRoute();
  });
  $("#offpeak-button").addEventListener("click", () => {
    applyOffPeak(state.itinerary);
    routeChanged(COPY[state.profile.tone].offPeak);
  });
  $("#reset-view").addEventListener("click", () => {
    if (state.map) state.map.setZoomAndCenter(11, [120.155, 30.265]);
    else drawFallbackRoute(true);
    toast("地图视图已复位，路线数据保持不变");
  });
  $$("[data-budget-view]").forEach((button) =>
    button.addEventListener("click", () => {
      state.budgetView = button.dataset.budgetView;
      $$("[data-budget-view]").forEach((item) =>
        item.classList.toggle("active", item === button),
      );
      $("#planning-view").hidden = state.budgetView !== "planning";
      $("#ledger-view").hidden = state.budgetView !== "ledger";
      if (state.budgetView === "ledger") renderLedger();
    }),
  );
  $("#budget-tier").addEventListener("change", (event) => {
    state.profile.budgetTier = event.target.value;
    state.profile.budgetAmount = getBudgetPresets(state.profile)[
      state.profile.budgetTier
    ];
    const routeId = state.itinerary.id;
    state.itinerary = buildItinerary({
      ...state.profile,
      itineraryId: routeId,
    });
    routeChanged(
      `已切换${BUDGET_RULES[state.profile.budgetTier].label}预算，主线项目已重新核算`,
    );
  });
  $("#budget-cap").addEventListener("change", (event) => {
    const minimum = getBudgetPresets(state.profile).low;
    const value = Math.max(minimum, money(event.target.value));
    state.profile.budgetAmount = value;
    const routeId = state.itinerary.id;
    state.itinerary = buildItinerary({
      ...state.profile,
      itineraryId: routeId,
    });
    routeChanged(`预算上限已设为 ${formatMoney(value)}，超预算项目已移出主线`);
  });
  $("#add-expense").addEventListener("click", openExpense);
  $("#expense-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const data = new FormData(event.currentTarget);
    const expense = {
      id: crypto.randomUUID ? crypto.randomUUID() : `expense-${Date.now()}`,
      amount: Number(data.get("amount")),
      payer: data.get("payer"),
      category: data.get("category"),
      day: Number(data.get("day")),
      note: data.get("note").trim(),
    };
    state.ledgers[state.itinerary.id] = [...currentExpenses(), expense];
    saveState();
    $("#expense-dialog").close();
    renderLedger();
    renderBudget();
    const total = currentExpenses().reduce((sum, item) => sum + item.amount, 0);
    toast(
      total / state.profile.budgetAmount >= 0.85
        ? "已记账。预算临近上限，请查看平价替代建议。"
        : "已记一笔，分摊与预算预警同步更新",
    );
    handleExpenseInsight(expense);
  });
  $$("[data-close]").forEach((button) =>
    button.addEventListener("click", () =>
      $(`#${button.dataset.close}`).close(),
    ),
  );
  $$("dialog").forEach((dialog) =>
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog && dialog.id !== "survey-dialog")
        dialog.close();
    }),
  );
  $("#agent-open").addEventListener("click", openAgent);
  $("#reminders-open").addEventListener("click", () => {
    renderReminders();
    $("#reminder-dialog").showModal();
  });
  $("#versions-open").addEventListener("click", () => {
    renderVersions();
    $("#version-dialog").showModal();
  });
  $("#export-pdf").addEventListener("click", exportItineraryPdf);
  $("#agent-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = event.currentTarget.elements.command;
    const command = input.value.trim();
    if (!command) return;
    executeAgentCommand(command);
    event.currentTarget.reset();
  });
  $$("[data-command]").forEach((button) => {
    button.addEventListener("click", () => {
      executeAgentCommand(button.dataset.command);
    });
  });
  $("#create-postcard").addEventListener("click", openPostcard);
  $("#download-postcard").addEventListener("click", downloadPostcard);
  $("#share-postcard").addEventListener("click", sharePostcard);
}

async function initialize() {
  $("#survey-origin").innerHTML = Object.keys(ORIGIN_COSTS)
    .map((city) => `<option value="${city}">${city}</option>`)
    .join("");
  $("#survey-date").min = new Date().toISOString().slice(0, 10);
  recordSnapshot(saved ? "恢复当前路线" : "初始主线");
  fillSurvey();
  bindEvents();
  renderAll();
  $("#close-survey").hidden = !saved;
  setSurveyStep(0);
  $("#survey-dialog").showModal();
  await loadLocalAmapConfig();
  loadAmap();
  loadWeather();
}

initialize();
