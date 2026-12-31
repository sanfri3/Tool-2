// netlify/functions/cancel-incomplete.js
// 미완료 A2U 결제를 조회하고 모두 취소하는 함수

const PI_API_KEY = process.env.PI_API_KEY;

exports.handler = async () => {
  const headers = {
    Authorization: `Key ${PI_API_KEY}`,
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  try {
    // 1. 미완료 결제 조회
    const listRes = await fetch(
      "https://api.minepi.com/v2/payments/incomplete_server_payments",
      { headers }
    );

    const listData = await listRes.json();
    const payments = listData.incomplete_server_payments || [];

    // 2. 모두 취소
    const cancelled = [];
    for (const p of payments) {
      const cancelRes = await fetch(
        `https://api.minepi.com/v2/payments/${p.identifier}/cancel`,
        { method: "POST", headers }
      );
      cancelled.push({
        id: p.identifier,
        status: cancelRes.status,
      });
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({
        success: true,
        found: payments.length,
        cancelled,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message }),
    };
  }
};
