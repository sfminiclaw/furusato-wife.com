/*
 * quality-filter.js — furusato-wife.com 品質フィルター v2.0
 *
 * AIチーム6体会議（R1〜R4）2026-06-04 確定・全掲載面の唯一の基準
 *
 * ═══ 基本フィルター6条件（v1から継続）═══
 *  🐛 虫：insectCount≥1で除外
 *  🥀 腐・傷み：rotCount≥3 かつ 全レビュー3%以上で除外
 *  📉 低評価：lowRatingRatio≥5%（★<4.3）で除外
 *  🚫 訳あり：wakeari=trueまたは商品名NGワードで除外
 *  📊 データ不足：reviewCount<10で除外
 *  ⏱ 期間：直近12ヶ月のレビューのみ判定
 *
 * ═══ v2新規追加機能 ═══
 *  🏅 ベイジアンスコアリング：(n×r + 10×4.0)/(n+10)
 *  🔄 鮮度補正：lastVerifiedAtから最大0.5まで減衰（365日）
 *  🏛 ポータル信頼スコア：チョイス1.00〜auPAY0.70
 *  😋 味リスクフィルター：tasteNegRate×0.40 + repurchaseNegRate×0.35 + ...
 *  💰 価格帯ルール：500万超→archive/500万超+1000万超→hidden
 *
 * 根拠：docs/plan-db-foundation-2026-06-04.html ／ DECISIONS.md
 * ★ 基準を変えるときはこのファイル・DECISIONS.md・ワークフロードキュメントを同時に直す
 */

// ═══════════════════════════════════════════════════════
// 1. 基本フィルター設定（v1継続）
// ═══════════════════════════════════════════════════════
const QUALITY_FILTER = {
  excludeWakeari: true,
  minReviewCount: 10,
  minReviewAverage: 4.3,
  insectThreshold: 1,
  rotCountThreshold: 3,
  rotRatioThreshold: 0.03,
  lowRatingRatioThreshold: 0.05,
  reviewWindowMonths: 12,
  ngNameKeywords: ['訳あり', 'わけあり', 'ワケあり', 'ワケアリ', '訳アリ', 'B級', '規格外', '不揃い']
};

// ═══════════════════════════════════════════════════════
// 2. ポータル信頼スコア（AIチーム6体会議 2026-06-04確定）
//    信頼性優先・成果報酬率はタイブレーク専用
// ═══════════════════════════════════════════════════════
const PORTAL_TRUST = {
  'ふるさとチョイス':  { score: 1.00, priority: 1 },
  'choice':            { score: 1.00, priority: 1 },
  'さとふる':          { score: 0.95, priority: 2 },
  'satofull':          { score: 0.95, priority: 2 },
  '楽天':              { score: 0.85, priority: 3 },
  '楽天ふるさと納税':   { score: 0.85, priority: 3 },
  'rakuten':           { score: 0.85, priority: 3 },
  'ふるさとプレミアム': { score: 0.75, priority: 4 },
  'premium':           { score: 0.75, priority: 4 },
  'ふるさと本舗':       { score: 0.70, priority: 5 },
  'honpo':             { score: 0.70, priority: 5 },
  'au PAYふるさと納税': { score: 0.70, priority: 5 },
  'aupay':             { score: 0.70, priority: 5 }
};
const PORTAL_TRUST_DEFAULT = 0.70;

// ═══════════════════════════════════════════════════════
// 3. 価格帯ルール（AIチーム6体会議 2026-06-04確定）
// ═══════════════════════════════════════════════════════
const PRICE_RULES = {
  ultraThreshold:   10000000, // 1000万円以上 → hidden（アフィリ非表示）
  premiumThreshold:  5000000, // 500万円以上  → archive（ランキング除外）
  // normal: 500万円未満 → standard表示
};

// ═══════════════════════════════════════════════════════
// 4. 味リスクフィルター設定（AIチーム5体会議 2026-06-04確定）
// ═══════════════════════════════════════════════════════
const TASTE_RISK = {
  weights: {
    tasteNegRate:        0.40,
    repurchaseNegRate:   0.35,
    oneTwoStarRate:      0.15,
    tasteKeywordHitRate: 0.10
  },
  categoryMultiplier: {
    seafood: { frozen: 1.15, fresh: 1.05 },
    fruit:   { frozen: 1.10, fresh: 1.05 },
    default: { frozen: 1.00, fresh: 1.00 }
  },
  threshold: {
    high:   0.45,  // 3万円以上：スコア≥0.45で除外
    normal: 0.55   // 2〜3万円：スコア≥0.55で除外
  }
};

// 味リスクキーワード辞書
const TASTE_NEGATIVE_KEYWORDS = [
  'まずい', 'おいしくない', 'おいしくなかった', '味が薄い', '薄味', '臭い', '生臭い',
  'パサパサ', 'パサつく', '水っぽい', '甘くない', '固い', 'かたい',
  '期待外れ', 'ガッカリ', 'がっかり', '残念', '微妙', '大したことない', '普通すぎる',
  'また頼まない', '二度と頼まない', 'リピートしない', 'リピートなし', 'リピートしない',
  '失敗した', '買わない方がいい', '不味い', 'まずかった'
];

// ═══════════════════════════════════════════════════════
// 5. ユーティリティ関数
// ═══════════════════════════════════════════════════════

function hasNgName(name) {
  return QUALITY_FILTER.ngNameKeywords.some(k => (name || '').includes(k));
}

function getPortalTrust(portal) {
  if (!portal) return PORTAL_TRUST_DEFAULT;
  const key = (portal || '').trim();
  return (PORTAL_TRUST[key] || {}).score || PORTAL_TRUST_DEFAULT;
}

function getPortalPriority(portal) {
  if (!portal) return 99;
  const key = (portal || '').trim();
  return (PORTAL_TRUST[key] || {}).priority || 99;
}

// ═══════════════════════════════════════════════════════
// 6. 価格帯判定（自動導出）
// ═══════════════════════════════════════════════════════

/**
 * 価格から priceTier を返す
 * @param {number} price 寄付額（円）
 * @returns {"normal"|"premium"|"ultra"}
 */
function getPriceTier(price) {
  const p = Number(price) || 0;
  if (p >= PRICE_RULES.ultraThreshold)   return 'ultra';
  if (p >= PRICE_RULES.premiumThreshold) return 'premium';
  return 'normal';
}

/**
 * priceTier から displayLayer を返す
 * @param {"normal"|"premium"|"ultra"} priceTier
 * @returns {"standard"|"archive"|"hidden"}
 */
function getDisplayLayer(priceTier) {
  if (priceTier === 'ultra')   return 'hidden';
  if (priceTier === 'premium') return 'archive';
  return 'standard';
}

/**
 * displayLayer から hideAffiliate を返す
 */
function shouldHideAffiliate(displayLayer) {
  return displayLayer === 'hidden' || displayLayer === 'archive';
}

// ═══════════════════════════════════════════════════════
// 7. スコアリング計算
// ═══════════════════════════════════════════════════════

/**
 * ベイジアンスコア計算
 * 式：(reviewCount × reviewScore + m × C) / (reviewCount + m)
 * m=10（信頼閾値）、C=4.0（全体平均）
 */
function calculateBayesianScore(reviewCount, reviewScore) {
  const n = Number(reviewCount) || 0;
  const r = Number(reviewScore) || 0;
  const m = 10;
  const C = 4.0;
  // データなし → 平均より一段低い保守的評価（2026-07-08修正：
  // C=4.0のままだと鮮度満点の新規登録品がレビュー実績品を全て追い抜き
  // 先頭が新着で埋まるため、実績品より確実に下になる値にする）
  const NO_REVIEW_PRIOR = 3.5;
  if (n === 0 || r === 0) return NO_REVIEW_PRIOR;
  return (n * r + m * C) / (n + m);
}

/**
 * 鮮度補正係数（1.0 → 0.5 の間で365日かけて線形減衰）
 * lastVerifiedAt が null/未入力の場合は 0.7 を返す
 */
function calculateFreshnessMultiplier(lastVerifiedAt) {
  if (!lastVerifiedAt) return 0.7;
  const verifiedDate = new Date(lastVerifiedAt);
  if (isNaN(verifiedDate.getTime())) return 0.7;
  const daysSince = (Date.now() - verifiedDate.getTime()) / (1000 * 60 * 60 * 24);
  // 90日以内は等しく満点（2026-07-08修正：レビュー0件同士では鮮度の
  // 微小な日数差だけで順位が決まり、新規登録品が毎回先頭を独占するため。
  // 90日を超えてから365日で0.5まで減衰）
  if (daysSince <= 90) return 1.0;
  return Math.max(0.5, 1.0 - ((daysSince - 90) / 275) * 0.5);
}

/**
 * 総合品質スコア計算
 * qualityScore = bayesianScore × portalTrust × freshnessMultiplier
 */
function calculateQualityScore(product) {
  const bayesian  = calculateBayesianScore(product.reviewCount, product.reviewScore);
  const trust     = getPortalTrust(product.portal);
  const freshness = calculateFreshnessMultiplier(product.lastVerifiedAt || product.updatedAt);
  return bayesian * trust * freshness;
}

/**
 * 全スコアフィールドを計算して product に上書きした新しいオブジェクトを返す
 */
function enrichScores(product) {
  const p       = Object.assign({}, product);
  const tier    = getPriceTier(p.price);
  const layer   = getDisplayLayer(tier);
  p.priceTier           = tier;
  p.displayLayer        = layer;
  p.hideAffiliate       = shouldHideAffiliate(layer);
  p.bayesianScore       = parseFloat(calculateBayesianScore(p.reviewCount, p.reviewScore).toFixed(4));
  p.trustMultiplier     = getPortalTrust(p.portal);
  p.freshnessMultiplier = parseFloat(calculateFreshnessMultiplier(p.lastVerifiedAt || p.updatedAt).toFixed(4));
  p.qualityScore        = parseFloat(calculateQualityScore(p).toFixed(4));
  return p;
}

// ═══════════════════════════════════════════════════════
// 8. 味リスクフィルター（v2新規）
// ═══════════════════════════════════════════════════════

/**
 * 味リスクスコア計算
 * データ未入力（null）の場合はフィルタースキップ（通過扱い）
 */
function calculateTasteRiskScore(product) {
  const w = TASTE_RISK.weights;
  const tasteNeg    = Number(product.tasteNegRate)        || 0;
  const repurchase  = Number(product.repurchaseNegRate)   || 0;
  const oneTwo      = Number(product.oneTwoStarRate)      || 0;
  const keyword     = Number(product.tasteKeywordHitRate) || 0;
  const baseScore   = tasteNeg * w.tasteNegRate
                    + repurchase * w.repurchaseNegRate
                    + oneTwo * w.oneTwoStarRate
                    + keyword * w.tasteKeywordHitRate;

  // カテゴリ補正（海鮮冷凍・果物冷凍はリスク高）
  const cat = (product.category || '').toLowerCase();
  const isFrozen = product.isFrozen === true;
  let mult = 1.0;
  if (isFrozen && (cat === '海鮮' || cat === 'seafood' || cat === 'カニ')) {
    mult = TASTE_RISK.categoryMultiplier.seafood.frozen;
  } else if (isFrozen && (cat === '果物' || cat === 'fruit')) {
    mult = TASTE_RISK.categoryMultiplier.fruit.frozen;
  }
  return baseScore * mult;
}

/**
 * 味リスクフィルター判定
 * true = 掲載可（フィルター通過）
 * false = 除外
 *
 * データ未入力（tasteNegRateがnull）はスキップ（通過）
 */
function passesTasteFilter(product) {
  // 手動フラグが立っていたら即除外
  if (product.tasteRiskFlag === true) return false;

  // 味リスクデータが未入力はスキップ（通過）
  if (product.tasteNegRate == null && product.repurchaseNegRate == null) return true;

  const score = calculateTasteRiskScore(product);
  const price = Number(product.price) || 0;
  const threshold = price >= 30000
    ? TASTE_RISK.threshold.high
    : TASTE_RISK.threshold.normal;

  return score < threshold;
}

// ═══════════════════════════════════════════════════════
// 9. 基本品質フィルター（v1継続・精密版）
// ═══════════════════════════════════════════════════════

function passesQualityRule(p) {
  if (!p) return false;
  const reviewCount = Number(p.reviewCount) || 0;

  // 💰 価格帯：ultra（1000万超）は掲載対象外
  if (getPriceTier(p.price) === 'ultra') return false;

  // 🚫 訳あり
  if (QUALITY_FILTER.excludeWakeari && (p.wakeari === true || hasNgName(p.name))) return false;

  // 📊 データ不足
  if (reviewCount < QUALITY_FILTER.minReviewCount) return false;

  // 🐛 虫
  if ((Number(p.insectCount) || 0) >= QUALITY_FILTER.insectThreshold) return false;

  // 🥀 腐・傷み
  const rot = Number(p.rotCount) || 0;
  if (rot >= QUALITY_FILTER.rotCountThreshold &&
      (rot / (reviewCount || 1)) >= QUALITY_FILTER.rotRatioThreshold) return false;

  // 📉 低評価（lowRatingRatioがあればそちら優先、なければ★平均で近似）
  if (p.lowRatingRatio != null) {
    if (Number(p.lowRatingRatio) >= QUALITY_FILTER.lowRatingRatioThreshold) return false;
  } else {
    const sc = Number(p.reviewScore) || 0;
    if (sc > 0 && sc < QUALITY_FILTER.minReviewAverage) return false;
  }

  // 😋 味リスクフィルター（v2追加）
  if (!passesTasteFilter(p)) return false;

  return true;
}

function applyQualityRule(products) {
  return (products || []).filter(passesQualityRule);
}

// ═══════════════════════════════════════════════════════
// 10. 簡易版（楽天API向け・後方互換）
// ═══════════════════════════════════════════════════════

function passesQualityFilter(name, reviewCount, reviewAverage) {
  if (QUALITY_FILTER.excludeWakeari && hasNgName(name)) return false;
  if ((Number(reviewCount) || 0) < QUALITY_FILTER.minReviewCount) return false;
  const avg = Number(reviewAverage) || 0;
  if (avg > 0 && avg < QUALITY_FILTER.minReviewAverage) return false;
  return true;
}

function applyQualityFilter(items) {
  return items.filter(item => {
    const p = item.Item || item;
    return passesQualityFilter(p.itemName, p.reviewCount, p.reviewAverage);
  });
}

// ═══════════════════════════════════════════════════════
// 11. ソート（ふるさとチョイス優先 → qualityScore降順）
// ═══════════════════════════════════════════════════════

/**
 * 表示用ソート
 * 1st: ふるさとチョイス優先（portal priority 昇順）
 * 2nd: qualityScore 降順
 * 3rd: 成果報酬率 降順（タイブレーク）
 */
/**
 * 商品のシリーズキーを返す（分散表示用）
 * ＜蘇州林＞＜料亭坂本屋＞等の事業者名を優先、なければ【】を除いた名前先頭
 */
function getSeriesKey(p) {
  const name = p.name || '';
  const m = name.match(/[＜<〈]\s*([^＞>〉]{2,20}?)\s*[＞>〉]/);
  if (m) return m[1].replace(/\s/g, '');
  return name.replace(/【[^】]*】/g, '').replace(/\s/g, '').slice(0, 10);
}

/**
 * 同一シリーズ（同一事業者）が連続で並ばないよう分散する
 * （2026-07-08追加：定期便3種×同事業者が先頭を占拠する問題の対策。
 *  スコア順を基本にしつつ、同キーが maxRun 件連続したら次の別キー商品を繰り上げる）
 */
function diversifyForDisplay(products, maxRun) {
  const limit = maxRun || 2;
  const remaining = [...products];
  const result = [];
  while (remaining.length) {
    let idx = remaining.findIndex(p => {
      if (result.length < limit) return true;
      const k = getSeriesKey(p);
      return !result.slice(-limit).every(r => getSeriesKey(r) === k);
    });
    if (idx === -1) idx = 0; // 残りが全部同一シリーズなら諦めてそのまま
    result.push(remaining.splice(idx, 1)[0]);
  }
  return result;
}

function sortForDisplay(products) {
  const RATES = {
    'ふるさとプレミアム': 0.03, 'premium': 0.03,
    'ふるさとチョイス': 0.023, 'choice': 0.023,
    'さとふる': 0.01, 'satofull': 0.01,
    'ふるさと本舗': 0.01, 'honpo': 0.01,
    'au PAYふるさと納税': 0.01, 'aupay': 0.01,
    '楽天': 0, '楽天ふるさと納税': 0, 'rakuten': 0
  };
  const sorted = [...products].sort((a, b) => {
    // 1st: portal priority（信頼順）
    const prioA = getPortalPriority(a.portal);
    const prioB = getPortalPriority(b.portal);
    if (prioA !== prioB) return prioA - prioB;
    // 2nd: qualityScore 降順
    const qA = Number(a.qualityScore) || calculateQualityScore(a);
    const qB = Number(b.qualityScore) || calculateQualityScore(b);
    if (Math.abs(qA - qB) > 0.01) return qB - qA;
    // 3rd: 成果報酬率（タイブレーク）
    const rA = RATES[a.portal] || 0;
    const rB = RATES[b.portal] || 0;
    return rB - rA;
  });
  // 同一シリーズ連続を分散（2026-07-08追加）
  // ポータル信頼順（DB原則）を崩さないよう、同一ポータル優先度グループ内でのみ入れ替える
  const groups = [];
  sorted.forEach(p => {
    const prio = getPortalPriority(p.portal);
    const last = groups[groups.length - 1];
    if (last && last.prio === prio) last.items.push(p);
    else groups.push({ prio, items: [p] });
  });
  return groups.flatMap(g => diversifyForDisplay(g.items));
}

// ═══════════════════════════════════════════════════════
// 12. 品質劣化アラートチェック（claude_or 指摘を採用）
// ═══════════════════════════════════════════════════════
const ALERT_THRESHOLDS = {
  VERIFICATION_OVERDUE_DAYS: 90,  // 90日未検証 → archive化
  SCORE_DROP_RATIO:          0.15 // スコア15%以上低下 → 手動レビュー推奨
};

/**
 * 品質アラートを返す
 * @returns {Array} アラートオブジェクトの配列（空配列 = 問題なし）
 */
function checkQualityAlerts(product, previousScore) {
  const alerts = [];
  const freshness = calculateFreshnessMultiplier(product.lastVerifiedAt || product.updatedAt);
  // 鮮度式の逆算（90日プラトー導入に合わせて2026-07-08修正）
  const daysSince = freshness >= 1.0 ? 0 : 90 + (1.0 - freshness) / 0.5 * 275;

  if (daysSince > ALERT_THRESHOLDS.VERIFICATION_OVERDUE_DAYS) {
    alerts.push({
      type: 'VERIFICATION_OVERDUE',
      productId: product.id,
      message: `最終確認から${Math.floor(daysSince)}日経過。アーカイブ化を推奨。`,
      recommendedAction: 'displayLayer=archive + hideAffiliate=true',
      priority: 'high'
    });
  }
  if (previousScore && product.qualityScore) {
    const drop = (previousScore - product.qualityScore) / previousScore;
    if (drop > ALERT_THRESHOLDS.SCORE_DROP_RATIO) {
      alerts.push({
        type: 'SCORE_DEGRADATION',
        productId: product.id,
        message: `品質スコアが${Math.round(drop * 100)}%低下（${previousScore.toFixed(2)} → ${product.qualityScore.toFixed(2)}）`,
        recommendedAction: 'manual_review_required',
        priority: 'medium'
      });
    }
  }
  return alerts;
}

// ═══════════════════════════════════════════════════════
// 13. エクスポート
// ═══════════════════════════════════════════════════════
if (typeof window !== 'undefined') {
  window.QUALITY_FILTER          = QUALITY_FILTER;
  window.PORTAL_TRUST            = PORTAL_TRUST;
  window.TASTE_RISK              = TASTE_RISK;
  window.TASTE_NEGATIVE_KEYWORDS = TASTE_NEGATIVE_KEYWORDS;
  // スコアリング
  window.getPriceTier            = getPriceTier;
  window.getDisplayLayer         = getDisplayLayer;
  window.shouldHideAffiliate     = shouldHideAffiliate;
  window.calculateBayesianScore  = calculateBayesianScore;
  window.calculateFreshnessMultiplier = calculateFreshnessMultiplier;
  window.calculateQualityScore   = calculateQualityScore;
  window.enrichScores            = enrichScores;
  window.calculateTasteRiskScore = calculateTasteRiskScore;
  window.passesTasteFilter       = passesTasteFilter;
  window.getPortalTrust          = getPortalTrust;
  window.getPortalPriority       = getPortalPriority;
  // フィルター
  window.passesQualityRule       = passesQualityRule;
  window.applyQualityRule        = applyQualityRule;
  window.passesQualityFilter     = passesQualityFilter;
  window.applyQualityFilter      = applyQualityFilter;
  // ソート
  window.sortForDisplay          = sortForDisplay;
  // アラート
  window.checkQualityAlerts      = checkQualityAlerts;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    QUALITY_FILTER, PORTAL_TRUST, TASTE_RISK, TASTE_NEGATIVE_KEYWORDS,
    getPriceTier, getDisplayLayer, shouldHideAffiliate,
    calculateBayesianScore, calculateFreshnessMultiplier, calculateQualityScore, enrichScores,
    calculateTasteRiskScore, passesTasteFilter,
    getPortalTrust, getPortalPriority,
    passesQualityRule, applyQualityRule,
    passesQualityFilter, applyQualityFilter,
    sortForDisplay, checkQualityAlerts,
    hasNgName
  };
}
