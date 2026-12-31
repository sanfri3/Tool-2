// netlify/functions/send-a2u.js
// 앱이 사용자에게 Test-Pi를 보내는 함수 (A2U)
// - accessToken 검증
// - create → (approve 생략) → submit TX → complete
// - A2U는 create 시 자동 approved 상태이므로 approve 호출 불필요
// - Seed는 환경변수 PI_WALLET_SEED에만 보관 (절대 코드에 하드코딩 금지)

const PI_API_KEY = process.env.PI_API_KEY;
const PI_WALLET_SEED = process.env.PI_WALLET_SEED; // 앱 지갑 secret seed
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
    if (!PI_WALLET_SEED) {
      return { statusCode: 500, headers, body: JSON.stringify({ error: "PI_WALLET_SEED not configured" }) };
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

    // 2. approve 생략 — A2U는 create 시 자동 approved
    // (U2A와 달리 /approve 호출 불필요)

    // 3. 블록체인 TX 제출 (Seed 사용)
    // TODO: stellar-sdk로 실제 트랜잭션 서명 및 제출 구현 필요
    // 현재는 Seed 존재 여부만 확인하고, complete 단계로 진행
    // 완전한 구현을 위해서는:
    // - 사용자 wallet address 확인
    // - Pi Testnet network passphrase
    // - stellar-sdk로 Payment operation 생성 후 서명/제출
    // - 반환된 txid를 complete에 사용

    let txid = null;
    // 예시 구조 (실제 구현 시 활성화):
    /*
    const StellarSdk = require('stellar-sdk');
    const server = new StellarSdk.Server('https://api.testnet.minepi.com');
    const sourceKeypair = StellarSdk.Keypair.fromSecret(PI_WALLET_SEED);
    // ... account load, transaction build, sign, submit ...
    // txid = submitResult.hash;
    */

    // 4. 완료 (complete)
    // A2U의 경우 txid가 있으면 body에 넣고, 없으면 빈 body로 시도
    const completeBody = txid ? { txid } : {};

    const completeRes = await fetch(`${PI_API_BASE}/payments/${paymentId}/complete`, {
      method: "POST",
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(completeBody),
    });

    const completeData = await completeRes.json().catch(() => ({}));
    if (!completeRes.ok) {
      return {
        statusCode: completeRes.status,
        headers,
        body: JSON.stringify({ 
          error: "Complete failed", 
          detail: completeData, 
          paymentId,
          note: "TX submit not yet implemented — complete may fail without valid txid"
        }),
      };
    }

    // complete 성공 시에만 success 반환
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        paymentId,
        txid: txid || null,
        message: "A2U payment created and completed (approve skipped)",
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
