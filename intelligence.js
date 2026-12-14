import { LOCATIONS, SEASONS } from "./data.js";
import {
  applyCostDelta,
  clamp,
  createNode,
  deepClone,
  refreshBudget,
  routeDistance,
} from "./core.js";

export const FEEDBACK_META = {
  dislike: { label: "这个点不好玩", action: "替换当前节点" },
  tired: { label: "太累", action: "缩短停留并增加后续缓冲" },
  expensive: { label: "预算偏高", action: "移除当前及后续可选付费项目" },
  crowded: { label: "人太多", action: "调整当前及后续时段" },
};

function dailyDistance(day) {
  let distance = 0;
  for (let index = 1; index < day.nodes.length; index += 1) {
    const [lng1, lat1] = day.nodes[index - 1].coords;
    const [lng2, lat2] = day.nodes[index].coords;
    distance += Math.hypot((lng2 - lng1) * 96, (lat2 - lat1) * 111);
  }
  return distance;
}

export function evaluateItinerary(itinerary, profile, weather = null) {
  const nodes = itinerary.days.flatMap((day) => day.nodes);
  const maxMinutes = Math.max(
    ...itinerary.days.map((day) =>
      day.nodes.reduce((sum, node) => sum + Number(node.duration || 0), 0),
    ),
  );
  const maxDistance = Math.max(...itinerary.days.map(dailyDistance));
  const physical = Math.round(
    clamp(
      100 -
        Math.max(0, maxMinutes - 330) / 4 -
        Math.max(0, maxDistance - 6) * 3,
      35,
      100,
    ),
  );
  const ratio = itinerary.budget.total / Math.max(1, profile.budgetAmount);
  const budget = Math.round(
    clamp(
      ratio <= 1 ? 100 - Math.abs(ratio - 0.8) * 70 : 100 - (ratio - 1) * 300,
      0,
      100,
    ),
  );
  const seasonalId = SEASONS[profile.season]?.locationId;
  const hasSeasonal = nodes.some((node) => node.id === seasonalId);
  const photo = Math.round(
    clamp(
      80 +
        (profile.interest === "photography" ? 12 : 4) +
        (hasSeasonal ? 5 : 0),
      0,
      100,
    ),
  );
  const averageCrowd =
    nodes.reduce((sum, node) => sum + node.crowd, 0) /
    Math.max(1, nodes.length);
  const crowdedRatio =
    nodes.filter((node) => node.crowd >= 70).length / Math.max(1, nodes.length);
  const crowd = Math.round(
    clamp(
      100 -
        averageCrowd * 0.55 -
        crowdedRatio * 20 +
        (itinerary.offPeak ? 8 : 0),
      25,
      100,
    ),
  );
  let season = hasSeasonal ? 98 : 78;
  if (weather?.rain >= 60) season -= 8;
  if (weather?.max >= 35) season -= 6;
  const dimensions = [
    {
      key: "physical",
      label: "体力强度",
      score: physical,
      detail: `最长单日 ${maxMinutes} 分钟、约 ${maxDistance.toFixed(1)} km`,
    },
    {
      key: "budget",
      label: "预算贴合度",
      score: budget,
      detail: `当前使用预算 ${Math.round(ratio * 100)}%`,
    },
    {
      key: "photo",
      label: "出片适配度",
      score: photo,
      detail: `${nodes.length} 个节点均已绑定机位与光线建议`,
    },
    {
      key: "crowd",
      label: "人流拥挤风险",
      score: crowd,
      detail: `${nodes.filter((node) => node.crowd >= 70).length} 个高客流参考节点`,
    },
    {
      key: "season",
      label: "季节适配度",
      score: season,
      detail: hasSeasonal
        ? `已嵌入${SEASONS[profile.season].title}`
        : "当前主线未嵌入季节限定节点",
    },
  ];
  const weights = {
    physical: 0.22,
    budget: 0.22,
    photo: 0.18,
    crowd: 0.2,
    season: 0.18,
  };
  const overall = Math.round(
    dimensions.reduce((sum, item) => sum + item.score * weights[item.key], 0),
  );
  const lowest = [...dimensions].sort((a, b) => a.score - b.score)[0];
  const conclusion =
    profile.tone === "gentle"
      ? `这条主线整体很均衡，可以从容出发。${lowest.label}相对更值得关注，已经为你保留弹性调整空间。`
      : `综合 ${overall}/100。主要扣分项为${lowest.label}（${lowest.score} 分），其余维度处于可控区间。`;
  return { overall, dimensions, conclusion };
}

function addMinutes(time, amount) {
  const [hours, minutes] = time.split(":").map(Number);
  const total = clamp(hours * 60 + minutes + amount, 0, 23 * 60 + 50);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function replacementFor(day, target, profile, dayIndex, nodeIndex) {
  const alternative = day.alternatives.find(
    (item) => item.name !== target.name,
  );
  if (!alternative) return null;
  const replacement = createNode(
    alternative.locationId,
    profile,
    dayIndex,
    nodeIndex,
  );
  replacement.name = alternative.name;
  replacement.uid = target.uid;
  replacement.time = target.time;
  replacement.isAlternative = true;
  applyCostDelta(replacement, alternative.costDelta);
  return replacement;
}

export function applyLocalFeedback(
  sourceItinerary,
  profile,
  dayIndex,
  nodeIndex,
  feedback,
) {
  if (!FEEDBACK_META[feedback]) throw new Error("不支持的节点反馈类型");
  const itinerary = deepClone(sourceItinerary);
  const day = itinerary.days[dayIndex];
  const target = day?.nodes[nodeIndex];
  if (!day || !target) throw new Error("反馈节点不存在");
  const originalName = target.name;
  if (feedback === "dislike") {
    const replacement = replacementFor(
      day,
      target,
      profile,
      dayIndex,
      nodeIndex,
    );
    if (replacement) day.nodes[nodeIndex] = replacement;
    else target.duration = Math.max(30, target.duration - 30);
  }
  if (feedback === "tired") {
    target.duration = Math.max(30, Math.round(target.duration * 0.65));
    day.nodes.slice(nodeIndex + 1).forEach((node) => {
      node.recoveryBuffer = 20;
    });
    itinerary.days.slice(dayIndex + 1).forEach((futureDay) => {
      futureDay.nodes[0].time = addMinutes(futureDay.nodes[0].time, 30);
    });
  }
  if (feedback === "expensive") {
    const paidComponents = target.components.filter(
      (component) => component.included && component.cost > 0,
    );
    if (paidComponents.length) {
      const reduction = paidComponents.reduce(
        (sum, component) => sum + component.cost,
        0,
      );
      applyCostDelta(target, -reduction);
    }
    itinerary.days.slice(dayIndex).forEach((futureDay, offset) => {
      futureDay.nodes.forEach((node, futureNodeIndex) => {
        if (offset === 0 && futureNodeIndex < nodeIndex) return;
        node.components.forEach((component) => {
          if (component.optional && component.included) {
            component.included = false;
            component.exclusionReason = "根据单点预算反馈，从后续主线移至备选";
          }
        });
      });
    });
  }
  if (feedback === "crowded") {
    target.time = nodeIndex === 0 ? "07:30" : addMinutes(target.time, -30);
    day.nodes.slice(nodeIndex + 1).forEach((node) => {
      node.crowdBuffer = 15;
    });
  }
  const changedTarget = day.nodes[nodeIndex];
  changedTarget.feedback = {
    type: feedback,
    label: FEEDBACK_META[feedback].label,
  };
  refreshBudget(itinerary, profile);
  itinerary.lastChange = {
    type: "local-feedback",
    dayIndex,
    nodeIndex,
    summary: `${originalName}：${FEEDBACK_META[feedback].action}，此前节点保持不变`,
  };
  return itinerary;
}

export function trimFutureBudget(sourceItinerary, profile, fromDayIndex) {
  const itinerary = deepClone(sourceItinerary);
  let removed = 0;
  let saved = 0;
  itinerary.days.slice(fromDayIndex + 1).forEach((day) => {
    day.nodes.forEach((node) =>
      node.components.forEach((component) => {
        if (component.optional && component.included) {
          component.included = false;
          component.exclusionReason = "大额消费后的后续预算微调";
          removed += 1;
          saved += component.cost;
        }
      }),
    );
  });
  refreshBudget(itinerary, profile);
  itinerary.lastChange = {
    type: "future-budget",
    dayIndex: fromDayIndex,
    summary: removed
      ? `仅微调第 ${fromDayIndex + 2} 天起的后续主线，${removed} 项移至备选，预计减少 ${saved} 元`
      : "后续没有可移除的可选付费项目，当前路线保持不变",
  };
  return itinerary;
}

function reminderDate(date, time, leadDays = 0, leadMinutes = 0) {
  const value = new Date(`${date}T${time}:00`);
  value.setDate(value.getDate() - leadDays);
  value.setMinutes(value.getMinutes() - leadMinutes);
  return value.toISOString();
}

function isHolidayOrWeekend(dateString) {
  const date = new Date(`${dateString}T12:00:00`);
  const monthDay = dateString.slice(5);
  const publicHoliday =
    monthDay === "01-01" ||
    (monthDay >= "05-01" && monthDay <= "05-05") ||
    (monthDay >= "10-01" && monthDay <= "10-07");
  return publicHoliday || date.getDay() === 0 || date.getDay() === 6;
}

export function buildReminders(itinerary, profile, weather = null) {
  const reminders = [];
  itinerary.days.forEach((day, dayIndex) => {
    const date = addDaysToDate(profile.startDate, dayIndex);
    day.nodes.forEach((node) => {
      const included = (componentName) =>
        node.components.some(
          (component) => component.included && component.name === componentName,
        );
      if (node.id === "lingyin")
        reminders.push({
          type: "reservation",
          title: "灵隐寺院预约",
          nodeUid: node.uid,
          detail: "提前核对飞来峰与寺院入场要求、实名信息和可预约时段。",
          remindAt: reminderDate(date, node.time, 1),
          level: "important",
        });
      if (node.experience && included(node.experience.name))
        reminders.push({
          type: "reservation",
          title: `${node.experience.name}预约`,
          nodeUid: node.uid,
          detail: `${node.experience.reservation}；确认人数、材料与退改规则。`,
          remindAt: reminderDate(date, node.time, 1),
          level: "important",
        });
      if (node.boat)
        reminders.push({
          type: "reservation",
          title: "西湖游船班次确认",
          nodeUid: node.uid,
          detail: "出发前核对码头、船型、停航信息与现场排队情况。",
          remindAt: reminderDate(date, node.time, 0, 120),
          level: "normal",
        });
      if (node.lowAltitude && included(node.lowAltitude.name))
        reminders.push({
          type: "reservation",
          title: "低空文旅预约与适航确认",
          nodeUid: node.uid,
          detail: "向持证运营方确认实名信息、空域、无风窗口和退改条款。",
          remindAt: reminderDate(date, node.time, 2),
          level: "urgent",
        });
      if (isHolidayOrWeekend(date) && node.crowd >= 65)
        reminders.push({
          type: "limit",
          title: `${node.name}节假日/周末限流提醒`,
          nodeUid: node.uid,
          detail: "节假日及周末可能采取预约或限流措施，请以景区当日公告为准。",
          remindAt: reminderDate(date, "08:00", 1),
          level: "important",
        });
    });
  });
  if (weather?.rain >= 50)
    reminders.push({
      type: "weather",
      title: "雨天穿搭与路线提醒",
      detail: `出发日降水概率 ${weather.rain}%。携带折叠伞、防滑鞋和防水收纳袋，必要时启用节点雨天备选。`,
      remindAt: reminderDate(profile.startDate, "08:00", 1),
      level: "urgent",
    });
  if (weather?.max >= 30)
    reminders.push({
      type: "weather",
      title: "防晒与补水提醒",
      detail: `出发日最高约 ${Math.round(weather.max)}°C。建议防晒、遮阳并补充饮水，避开正午长时间暴露。`,
      remindAt: reminderDate(profile.startDate, "08:00", 1),
      level: "important",
    });
  if (weather?.min <= 8)
    reminders.push({
      type: "weather",
      title: "低温穿搭提醒",
      detail: `出发日最低约 ${Math.round(weather.min)}°C。采用分层穿搭，湖边与夜间增加防风外套。`,
      remindAt: reminderDate(profile.startDate, "20:00", 1),
      level: "normal",
    });
  return reminders.sort((a, b) => a.remindAt.localeCompare(b.remindAt));
}

function addDaysToDate(dateString, days) {
  const date = new Date(`${dateString}T12:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function routeFingerprint(itinerary, profile) {
  return JSON.stringify({
    budgetAmount: profile.budgetAmount,
    days: itinerary.days.map((day) =>
      day.nodes.map((node) => ({
        uid: node.uid,
        id: node.id,
        name: node.name,
        time: node.time,
        coords: node.coords,
        duration: node.duration,
        components: node.components.map((component) => [
          component.name,
          component.cost,
          component.included,
        ]),
        feedback: node.feedback?.type,
      })),
    ),
  });
}

export function createSnapshot(itinerary, profile, label = "路线调整") {
  return {
    id: `version-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    routeId: itinerary.id,
    label,
    createdAt: new Date().toISOString(),
    signature: routeFingerprint(itinerary, profile),
    budgetTotal: itinerary.budget.total,
    distance: itinerary.budget.distance,
    nodeCount: itinerary.days.reduce((sum, day) => sum + day.nodes.length, 0),
    itinerary: deepClone(itinerary),
  };
}

export function addSnapshot(versions, itinerary, profile, label, limit = 20) {
  const signature = routeFingerprint(itinerary, profile);
  if (versions.at(-1)?.signature === signature) return versions;
  return [...versions, createSnapshot(itinerary, profile, label)].slice(-limit);
}

export function compareWithVersion(currentItinerary, version) {
  const currentNodes = currentItinerary.days.flatMap((day) => day.nodes);
  const versionNodes = version.itinerary.days.flatMap((day) => day.nodes);
  const currentNames = new Set(currentNodes.map((node) => node.name));
  const versionNames = new Set(versionNodes.map((node) => node.name));
  return {
    budgetDelta: currentItinerary.budget.total - version.itinerary.budget.total,
    distanceDelta: Number(
      (
        currentItinerary.budget.distance - version.itinerary.budget.distance
      ).toFixed(1),
    ),
    nodeDelta: currentNodes.length - versionNodes.length,
    added: currentNodes
      .filter((node) => !versionNames.has(node.name))
      .map((node) => node.name),
    removed: versionNodes
      .filter((node) => !currentNames.has(node.name))
      .map((node) => node.name),
  };
}

const DAY_NUMBERS = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  1: 0,
  2: 1,
  3: 2,
  4: 3,
  5: 4,
};

export function parseAgentCommand(text, context) {
  const input = String(text || "").trim();
  if (!input)
    return {
      kind: "unclear",
      question: "请告诉我希望调整哪个节点，以及更关注体力、预算还是体验。",
    };
  const feedback = /不好玩|无聊|不喜欢|换掉|替换/.test(input)
    ? "dislike"
    : /太累|轻松点|体力|休息/.test(input)
      ? "tired"
      : /预算偏高|太贵|便宜点|省钱|费用高/.test(input)
        ? "expensive"
        : /人太多|拥挤|错峰/.test(input)
          ? "crowded"
          : null;
  const dayMatch = input.match(/第([一二三四五1-5])[天日]/);
  const dayIndex = dayMatch ? DAY_NUMBERS[dayMatch[1]] : null;
  const nodes = context.itinerary.days.flatMap((day) => day.nodes);
  const namedNode = nodes.find((node) => input.includes(node.name));
  let target =
    namedNode || nodes.find((node) => node.uid === context.selectedNodeUid);
  let targetDayIndex = target
    ? context.itinerary.days.findIndex((day) =>
        day.nodes.some((node) => node.uid === target.uid),
      )
    : dayIndex;
  if (!target && dayIndex !== null && feedback) {
    const candidates = context.itinerary.days[dayIndex]?.nodes || [];
    target =
      feedback === "tired"
        ? [...candidates].sort((a, b) => b.duration - a.duration)[0]
        : feedback === "crowded"
          ? [...candidates].sort((a, b) => b.crowd - a.crowd)[0]
          : candidates[0];
    targetDayIndex = dayIndex;
  }
  if (feedback && target) {
    const nodeIndex = context.itinerary.days[targetDayIndex].nodes.findIndex(
      (node) => node.uid === target.uid,
    );
    return {
      kind: "feedback",
      feedback,
      dayIndex: targetDayIndex,
      nodeIndex,
      nodeName: target.name,
    };
  }
  if (/后续|接下来|后面/.test(input) && /预算|消费|省钱|微调/.test(input)) {
    return {
      kind: "future-budget",
      dayIndex: dayIndex ?? context.selectedDay ?? 0,
    };
  }
  if (/错峰/.test(input)) return { kind: "off-peak" };
  return {
    kind: "unclear",
    question:
      "为了不全盘重制路线，只需补充一点：你想调整哪一天、哪个节点？也可以直接说“第二天灵隐寺太累”或“这个点预算偏高”。",
  };
}

export function analyzeLargeExpense(expense, expenses, profile) {
  const total = expenses.reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0,
  );
  const remaining = profile.budgetAmount - total;
  const remainingRatio = remaining / Math.max(1, profile.budgetAmount);
  const threshold = Math.max(200, profile.budgetAmount * 0.1);
  const isLarge = Number(expense.amount) >= threshold;
  return {
    isLarge,
    total,
    remaining,
    remainingRatio,
    suggestion: isLarge
      ? `这笔 ${Math.round(expense.amount)} 元消费已达到大额提醒阈值。当前剩余预算 ${Math.round(remaining)} 元（${Math.round(remainingRatio * 100)}%）。可将第 ${expense.day + 2} 天起的可选付费项目移至备选，之前路线不变。`
      : `已记账。当前剩余预算 ${Math.round(remaining)} 元（${Math.round(remainingRatio * 100)}%）。`,
  };
}
