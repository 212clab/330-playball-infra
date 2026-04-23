// k6 Script - Order Payment (결제 처리)
// POST /order/mypage/orders/{orderId}/payment
// ※ 선행: 주문 생성(order-create) 완료 상태에서 실행
// ※ paymentMethod: TOSS_PAY(기본), KAKAO_PAY → 즉시 완료(목업), BANK_TRANSFER → 입금 대기
import http from 'k6/http';
import { sleep } from 'k6';
import {
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || { orderId: 1, paymentMethod: 'TOSS_PAY' };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/order/mypage/orders/${data.orderId}/payment`;

  const payload = JSON.stringify({
    paymentMethod: data.paymentMethod || 'TOSS_PAY',
  });

  const res = http.post(url, payload, {
    headers: headers,
    tags: { name: 'order-payment' },
  });

  logRequest('POST', url, { orderId: data.orderId, paymentMethod: data.paymentMethod }, headers, res);
  checkAndRecord(res, 'order-payment');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('order', 'payment');
