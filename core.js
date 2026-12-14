import {
  ALTERNATIVES,
  BUDGET_RULES,
  DAY_BLUEPRINTS,
  LOCATIONS,
  ORIGIN_COSTS,
  SEASONS,
  TIME_SLOTS,
} from "./data.js";

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const money = (value) => Math.round(Number(value) || 0);
export const deepClone = (value) => JSON.parse(JSON.stringify(value));

export function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function getBudgetPresets(profile) {
  const days = clamp(Number(profile.days) || 3, 1, 5);
  const origin = ORIGIN_COSTS[profile.origin] ?? ORIGIN_COSTS["其他城市"];
  const requiredTickets = DAY_BLUEPRINTS.slice(0, days)
    .flatMap((day) => day.locationIds)
    .reduce((sum, locationId) => sum + (LOCATIONS[locationId]?.cost || 0), 0);
  const baseline =
    origin + days * 91 + Math.max(0, days - 1) * 90 + requiredTickets;
  return {
    low: Math.ceil(baseline / 100) * 100,
    medium: Math.ceil((baseline + 650 * days) / 100) * 100,
    high: Math.ceil((baseline + 1700 * days) / 100) * 100,
  };
}

export function haversine(a, b) {
  const toRad = (degree) => (degree * Math.PI) / 180;
  const [lng1, lat1] = a;
  const [lng2, lat2] = b;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function routeDistance(days) {
  return days.reduce((total, day) => {
    for (let index = 1; index < day.nodes.length; index += 1) {
      total += haversine(day.nodes[index - 1].coords, day.nodes[index].coords);
    }
    return total;
  }, 0);
}

function outfitFor(location, profile) {
  const season = SEASONS[profile.season] || SEASONS.spring;
  const style =
    profile.interest === "photography"
      ? "新中式轻奢"
      : profile.personality === "solo"
        ? "清冷宋式极简"
        : "松弛骑行休闲风";
  const layer =
    profile.season === "winter"
      ? "羊毛长外套、防滑鞋"
      : profile.season === "summer"
        ? "透气亚麻、遮阳帽"
        : "轻薄针织、舒适步行鞋";
  return {
    style,
    detail: `${season.palette}为主色，${layer}，以一件小配饰呼应${location.name}。`,
    rental:
      "租赁门店建议在龙翔桥或湖滨商圈就近筛选，出发前核验卫生、押金与还衣时间。",
    low: "平价参考：自有基础款 + 丝巾/木质配饰，约 80—180 元。",
    high: "高端参考：新中式定制套装 + 手工配饰，约 900—2200 元。",
  };
}

export function createNode(locationId, profile, dayIndex = 0, nodeIndex = 0) {
  const source = LOCATIONS[locationId];
  if (!source) throw new Error(`未知地点：${locationId}`);
  const node = deepClone(source);
  node.uid = `d${dayIndex + 1}-${locationId}-${nodeIndex}`;
  const groupTimeSlots = ["09:00", "11:00", "14:30", "16:30", "19:00"];
  node.time =
    profile.intent === "group"
      ? groupTimeSlots[nodeIndex] || "19:00"
      : TIME_SLOTS[nodeIndex] || "19:00";
  node.pace =
    profile.intent === "group"
      ? "统一集合与讲解"
      : profile.party === "friends"
        ? "结伴集合与共同体验"
        : "独立停留与弹性步行";
  node.components = [];
  if (node.cost > 0)
    node.components.push({
      name: "门票/基础项目",
      category: "tickets",
      cost: node.cost,
      included: true,
    });
  node.outfit = outfitFor(node, profile);
  node.filter =
    profile.tone === "gentle"
      ? "低饱和青绿，柔光与轻颗粒"
      : "自然色温，高清晰度与克制对比";
  node.bgm =
    profile.personality === "solo"
      ? "古琴、轻环境声，保留空间感"
      : "轻器乐与 lo-fi，节奏简明";
  node.socialTip =
    profile.intent === "group"
      ? "跟团节奏：以导游集合时间为准，保留节点内自由拍摄窗口。"
      : profile.party === "friends"
        ? "结伴节奏：每个节点约定集合点，体验项目统一确认人数。"
        : "独行节奏：预留 20 分钟自由停留，重要场次提前预约。";
  if (node.experience) {
    node.components.push({
      name: node.experience.name,
      category: "creative",
      cost: node.experience.price,
      included: profile.budgetTier !== "low",
      optional: true,
      exclusionReason:
        profile.budgetTier === "low" ? "低挡预算：移至备选，不计入主行程" : "",
    });
  }
  if (node.lowAltitude) {
    node.components.push({
      name: node.lowAltitude.name,
      category: "lowAltitude",
      cost: node.lowAltitude.price,
      included: profile.budgetTier === "high",
      optional: true,
      exclusionReason:
        profile.budgetTier !== "high"
          ? "仅高挡预算纳入主线，其余档位放入备选"
          : "",
    });
  }
  return node;
}

export function applyCostDelta(node, costDelta) {
  let discount = Math.max(0, -Number(costDelta || 0));
  if (!discount) return node;
  const components = [...node.components].sort(
    (a, b) => Number(b.optional) - Number(a.optional) || b.cost - a.cost,
  );
  components.forEach((component) => {
    if (!component.included || discount <= 0) return;
    const deduction = Math.min(component.cost, discount);
    component.cost -= deduction;
    discount -= deduction;
    if (component.optional && component.cost === 0) {
      component.included = false;
      component.exclusionReason = "天气或预算备选已移除此付费项目";
    }
  });
  return node;
}

function ensureSeasonalNode(days, profile) {
  const seasonal = SEASONS[profile.season] || SEASONS.spring;
  if (
    days.some((day) =>
      day.nodes.some((node) => node.id === seasonal.locationId),
    )
  )
    return;
  const dayIndex =
    profile.season === "autumn" ? Math.min(1, days.length - 1) : 0;
  const target = days[dayIndex];
  const insertAt = Math.min(2, target.nodes.length);
  const node = createNode(seasonal.locationId, profile, dayIndex, insertAt);
  node.isSeasonal = true;
  target.nodes.splice(insertAt, 0, node);
  const originalTimes = new Map(
    target.nodes.map((item) => [item.uid, item.time]),
  );
  target.nodes.forEach((item, index) => {
    item.time = originalTimes.get(item.uid) || TIME_SLOTS[index] || "19:00";
    item.uid = `d${dayIndex + 1}-${item.id}-${index}`;
  });
}

function rebalanceBudget(itinerary, profile) {
  let budget = calculateBudget(itinerary, profile);
  if (budget.total <= profile.budgetAmount) {
    itinerary.budget = budget;
    return;
  }
  const optionalNodes = itinerary.days
    .flatMap((day) => day.nodes)
    .flatMap((node) =>
      node.components
        .filter((component) => component.optional && component.included)
        .map((component) => ({ node, component })),
    )
    .sort((a, b) => b.component.cost - a.component.cost);
  for (const { node, component } of optionalNodes) {
    if (budget.total <= profile.budgetAmount) break;
    component.included = false;
    component.exclusionReason = "当前自定义预算不足，已自动移至备选";
    node.autoExcluded = true;
    budget = calculateBudget(itinerary, profile);
  }
  itinerary.budget = budget;
}

export function buildItinerary(profile) {
  const normalized = {
    ...profile,
    days: clamp(Number(profile.days) || 3, 1, 5),
    budgetTier: BUDGET_RULES[profile.budgetTier]
      ? profile.budgetTier
      : "medium",
    season: SEASONS[profile.season] ? profile.season : "spring",
  };
  const presets = getBudgetPresets(normalized);
  normalized.budgetAmount = Math.max(
    money(normalized.budgetAmount) || presets[normalized.budgetTier],
    presets.low,
  );
  const days = DAY_BLUEPRINTS.slice(0, normalized.days).map(
    (blueprint, dayIndex) => ({
      day: dayIndex + 1,
      title: blueprint.title,
      area: blueprint.area,
      nodes: blueprint.locationIds.map((id, nodeIndex) =>
        createNode(id, normalized, dayIndex, nodeIndex),
      ),
      alternatives: deepClone(ALTERNATIVES[dayIndex] || []),
    }),
  );
  ensureSeasonalNode(days, normalized);
  const itinerary = {
    id:
      profile.itineraryId ||
      `route-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: `${SEASONS[normalized.season].label}日杭州 · ${normalized.days} 日唯一主线`,
    days,
    generatedAt: new Date().toISOString(),
    offPeak: false,
  };
  rebalanceBudget(itinerary, normalized);
  return itinerary;
}

export function calculateBudget(itinerary, profile) {
  const rule = BUDGET_RULES[profile.budgetTier] || BUDGET_RULES.medium;
  const dayCount = itinerary.days.length;
  const distance = routeDistance(itinerary.days);
  const categories = {
    lodging: 0,
    food: 0,
    transport: 0,
    tickets: 0,
    creative: 0,
    lowAltitude: 0,
  };
  categories.lodging = Math.max(0, dayCount - 1) * rule.lodging;
  categories.food = dayCount * rule.food;
  categories.transport =
    (ORIGIN_COSTS[profile.origin] ?? ORIGIN_COSTS["其他城市"]) +
    dayCount * rule.localTransport +
    Math.ceil(distance * (profile.budgetTier === "low" ? 0.4 : 1.2));
  categories.creative =
    dayCount > 1 && profile.budgetTier !== "low" ? rule.creative : 0;
  itinerary.days.forEach((day) =>
    day.nodes.forEach((node) =>
      node.components.forEach((component) => {
        if (component.included)
          categories[component.category] =
            (categories[component.category] || 0) + component.cost;
      }),
    ),
  );
  const total = Object.values(categories).reduce(
    (sum, value) => sum + value,
    0,
  );
  return {
    categories,
    total,
    cap: profile.budgetAmount,
    remaining: profile.budgetAmount - total,
    ratio: profile.budgetAmount ? total / profile.budgetAmount : 0,
    distance: Number(distance.toFixed(1)),
    baseline: getBudgetPresets(profile).low,
  };
}

export function refreshBudget(itinerary, profile) {
  itinerary.budget = calculateBudget(itinerary, profile);
  return itinerary.budget;
}

export function applyOffPeak(itinerary) {
  itinerary.days.forEach((day) => {
    const crowded = day.nodes.some((node) => node.crowd >= 70);
    day.nodes.forEach((node, index) => {
      if (crowded && index === 0) node.time = "07:30";
      if (node.crowd >= 75 && index > 0)
        node.time = index === day.nodes.length - 1 ? "18:30" : node.time;
    });
  });
  itinerary.offPeak = true;
  return itinerary;
}

export function calculateSettlement(expenses, people) {
  const total = expenses.reduce(
    (sum, expense) => sum + Number(expense.amount || 0),
    0,
  );
  const share = people.length ? total / people.length : 0;
  const paid = Object.fromEntries(people.map((person) => [person, 0]));
  expenses.forEach((expense) => {
    if (Object.hasOwn(paid, expense.payer))
      paid[expense.payer] += Number(expense.amount || 0);
  });
  const balances = people.map((person) => ({
    person,
    paid: paid[person],
    share,
    balance: paid[person] - share,
  }));
  return { total, share, balances };
}

export function calculateSunTimes(
  dateInput,
  latitude = 30.25,
  longitude = 120.16,
) {
  const date = new Date(dateInput);
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = Math.floor(
    (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) -
      start) /
      86400000,
  );
  const gamma = ((2 * Math.PI) / 365) * (day - 1);
  const equation =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const declination =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const latRad = (latitude * Math.PI) / 180;
  const zenith = (90.833 * Math.PI) / 180;
  const cosHour =
    (Math.cos(zenith) - Math.sin(latRad) * Math.sin(declination)) /
    (Math.cos(latRad) * Math.cos(declination));
  if (cosHour < -1 || cosHour > 1)
    return {
      sunrise: "--:--",
      sunset: "--:--",
      golden: "--:--",
      blue: "--:--",
    };
  const hourAngle = (Math.acos(cosHour) * 180) / Math.PI;
  const toTime = (minutes) => {
    const normalized = ((minutes % 1440) + 1440) % 1440;
    const hours = Math.floor(normalized / 60);
    const mins = Math.floor(normalized % 60);
    return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
  };
  const sunriseUtc = 720 - 4 * (longitude + hourAngle) - equation;
  const sunsetUtc = 720 - 4 * (longitude - hourAngle) - equation;
  const chinaOffset = 8 * 60;
  return {
    sunrise: toTime(sunriseUtc + chinaOffset),
    sunset: toTime(sunsetUtc + chinaOffset),
    golden: toTime(sunsetUtc + chinaOffset - 60),
    blue: toTime(sunsetUtc + chinaOffset + 20),
  };
}

export function itinerarySummary(itinerary) {
  const nodes = itinerary.days.flatMap((day) => day.nodes);
  return {
    days: itinerary.days.length,
    nodes: nodes.length,
    includedPaidItems: nodes
      .flatMap((node) => node.components)
      .filter((component) => component.included).length,
    alternatives: itinerary.days.reduce(
      (sum, day) => sum + day.alternatives.length,
      0,
    ),
  };
}
