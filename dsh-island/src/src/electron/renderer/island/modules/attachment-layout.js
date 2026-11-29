/**
 * @layer 前端排版算法层（平台无关）
 * @porting 主岛输入框附件（至多 6 项）自适应 1–3 行排版器，严格保持文件选中先后顺序。
 * - 卡片约束：图片 `minWidth=76`、`preferredWidth=clamp(aspectRatio*80, 102, 192)`；文档 `minWidth=108`、`preferredWidth=clamp(nameWidth+50, 114, 190)`；
 * - 余宽分配：`width = minWidth + (preferredWidth - minWidth) * shrinkShare + surplus * weights[i] / totalWeight`；
 * - 切分代价函数：`rowCosts=[0, 0, 0.25, 1.15]` + `0.35 * ((cardSpace-occupied)/width)^2 + Σ(6*widthLoss^2 + heightLoss^2 + 0.15*imagePadding)`，
 *   全枚举 1–3 行连续切分方案并选取总代价最小解。
 */
window.layoutComposerAttachments = function layoutComposerAttachments(items, width, gap, measureName) {
  if (items.length === 0) return [];

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  const cards = items.map((item) => {
    const image = item.category === 'image';
    const aspectRatio = clamp(item.thumbAspectRatio || 1.5, 0.65, 2.4);
    return {
      item,
      image,
      aspectRatio,
      minWidth: image ? 76 : 108,
      preferredWidth: image ? clamp(aspectRatio * 80, 102, 192) : clamp(measureName(item.name) + 50, 114, 190),
    };
  });

  function measureRow(group, rowCount) {
    const cardSpace = width - gap * (group.length - 1);
    const minimum = group.reduce((sum, card) => sum + card.minWidth, 0);
    const preferred = group.reduce((sum, card) => sum + card.preferredWidth, 0);
    if (cardSpace < minimum && group.length > 1) return null;
    const maxHeight = rowCount === 3 ? 76 : 106;

    // 单张照片按可辨识的比例放大，多张或混排时分配整行宽度。
    const single = group[0];
    const maxSingle = single.image ? clamp(single.aspectRatio * 108, 112, 260) : Math.max(248, single.preferredWidth);
    const occupied = group.length === 1 ? Math.min(cardSpace, maxSingle) : cardSpace;
    const shrinkShare = clamp((occupied - minimum) / (preferred - minimum), 0, 1);
    const surplus = Math.max(0, occupied - preferred);
    // 图片达到目标高度后，把更多余宽让给文件名或更宽的图片。
    const weights = group.map(card => card.image
      ? clamp(maxHeight * card.aspectRatio - card.preferredWidth, 6, 120)
      : 80);
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const tiles = group.map((card, index) => ({
      item: card.item,
      image: card.image,
      aspectRatio: card.aspectRatio,
      width: group.length === 1 ? occupied
        : card.minWidth + (card.preferredWidth - card.minWidth) * shrinkShare + surplus * weights[index] / totalWeight,
    }));

    const imageHeights = tiles.filter(tile => tile.image)
      .map(tile => tile.width / tile.aspectRatio)
      .sort((a, b) => a - b);
    const height = imageHeights.length
      ? Math.round(clamp(imageHeights[Math.floor((imageHeights.length - 1) / 2)], 52, maxHeight))
      : 42;
    let cost = 0.35 * ((cardSpace - occupied) / width) ** 2;
    tiles.forEach((tile, index) => {
      const widthLoss = Math.max(0, 1 - tile.width / group[index].preferredWidth);
      const heightLoss = tile.image ? Math.max(0, 1 - height / 72) : 0;
      const imagePadding = tile.image ? Math.max(0, 1 - height * tile.aspectRatio / tile.width) : 0;
      cost += 6 * widthLoss ** 2 + heightLoss ** 2 + 0.15 * imagePadding;
    });
    return { height, tiles, cost };
  }

  let bestRows = [];
  let bestCost = Infinity;
  // 第三行有更高代价，只在文件名或缩略图的可读性明显改善时使用。
  const rowCosts = [0, 0, 0.25, 1.15];
  for (let rowCount = 1; rowCount <= Math.min(3, cards.length); rowCount++) {
    function trySplit(start, rows, cost) {
      const rowsLeft = rowCount - rows.length;
      if (rowsLeft === 0) {
        if (cost < bestCost) {
          bestCost = cost;
          bestRows = rows;
        }
        return;
      }
      const endLimit = cards.length - rowsLeft + 1;
      const firstEnd = rowsLeft === 1 ? endLimit : start + 1;
      for (let end = firstEnd; end <= endLimit; end++) {
        const row = measureRow(cards.slice(start, end), rowCount);
        if (row) trySplit(end, [...rows, row], cost + row.cost);
      }
    }
    trySplit(0, [], rowCosts[rowCount]);
  }
  return bestRows;
};
