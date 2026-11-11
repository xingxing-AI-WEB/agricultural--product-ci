/** 视频加热订单状态与时间生效口径的唯一来源。 */

const STATUS = {
  PENDING_PAY: 0,
  SCHEDULED: 1,
  LIVE: 2,
  CANCELLED: 3,
  ENDED: 4,
};

const STATUS_TEXT = {
  0: '待支付',
  1: '待生效',
  2: '生效中',
  3: '已取消',
  4: '已结束',
};

function effectiveStatus(row, now) {
  const status = Number(row && row.status);
  const t = now === undefined || now === null ? Date.now() : Number(now);
  if (status === STATUS.SCHEDULED && Number(row.startAt || 0) <= t) return STATUS.LIVE;
  if (status === STATUS.LIVE && Number(row.endAt || 0) > 0 && Number(row.endAt) < t) {
    return STATUS.ENDED;
  }
  return status;
}

module.exports = { STATUS, STATUS_TEXT, effectiveStatus };
