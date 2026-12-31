// netlify/functions/send-a2u.js
// 앱이 사용자에게 Test-Pi를 보내는 함수 (A2U)
// - accessToken 검증 추가
// - create → approve → complete 까지 수행
// - complete 성공 시에만 success: true 반환

const PI_API_KEY = process.env.PI_API_KEY;
const PI_API_BASE = "https://api.minepi.com/v2";

exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "POST only" }) };
  }

  try {
    const { uid, accessToken } = JSON.parse(event.body || "{}");

    if (!uid) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "uid required" }) };
    }
    if (!accessToken) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "accessToken required" }) };
    }

    // 0. accessToken으로 사용자 검증 (Pi /me)
    const meRes = await fetch(`${PI_API_BASE}/me`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!meRes.ok) {
      const meErr = await meRes.json().catch(() => ({}));
      return {
        statusCode: 401,
        headers,
        body: JSON.stringify({ error: "Invalid accessToken", detail: meErr }),
      };
    }

    const meData = await meRes.json();
    if (meData.uid !== uid) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({ error: "uid does not match accessToken" }),
      };
    }

    // 1. A2U 결제 생성
    const createRes = await fetch(`${PI_API_BASE}/payments`, {
      method: "POST",
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        payment: {
          amount: 0.01,
          memo: "Mnemonic Tool Test-Pi reward",
          metadata: { source: "hackathon-a2u" },
          uid: uid,
        },
      }),
    });

    const createData = await createRes.json();
    if (!createRes.ok) {
      return { statusCode: createRes.status, headers, body: JSON.stringify(createData) };
    }

    const paymentId = createData.identifier;
    if (!paymentId) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: "No paymentId returned from create" }),
      };
    }

    // 2. 승인 (approve)
    const approveRes = await fetch(`${PI_API_BASE}/payments/${paymentId}/approve`, {
      method: "POST",
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        "Content-Type": "application/json",
      },
    });

    const approveData = await approveRes.json().catch(() => ({}));
    if (!approveRes.ok) {
      return {
        statusCode: approveRes.status,
        headers,
        body: JSON.stringify({ error: "Approve failed", detail: approveData }),
      };
    }

    // 3. 완료 (complete) — A2U는 서버가 지불자이므로 txid 없이 complete
    const completeRes = await fetch(`${PI_API_BASE}/payments/${paymentId}/complete`, {
      method: "POST",
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}), // A2U complete는 보통 빈 body 또는 txid 없이 호출
    });

    const completeData = await completeRes.json().catch(() => ({}));
    if (!completeRes.ok) {
      return {
        statusCode: completeRes.status,
        headers,
        body: JSON.stringify({ error: "Complete failed", detail: completeData, paymentId }),
      };
    }

    // complete 성공 시에만 success 반환
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        paymentId,
        message: "A2U payment created, approved, and completed",
        complete: completeData,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Server error" }),
    };
  }
};
