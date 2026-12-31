// netlify/functions/send-a2u.js
// 앱이 사용자에게 Test-Pi를 보내는 함수 (A2U)
// - accessToken 검증
// - incomplete 결제 자동 취소 후 새 결제 진행
// - create → stellar TX 제출 (Seed 사용) → complete
// - A2U는 approve 불필요
// - 필요한 환경변수: PI_API_KEY, PI_WALLET_SEED

const StellarSdk = require("@stellar/stellar-sdk");

const PI_API_KEY = process.env.PI_API_KEY;
const PI_WALLET_SEED = process.env.PI_WALLET_SEED;
const PI_API_BASE = "https://api.minepi.com/v2";
const HORIZON_URL = "https://api.testnet.minepi.com";
const NETWORK_PASSPHRASE = "Pi Testnet";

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
    if (!PI_API_KEY) {
      return { statusCode: 500, headers, body: JSON.stringify({ error: "PI_API_KEY not configured" }) };
    }

    // 0. accessToken으로 사용자 검증 (Pi /me)
    const meRes = await fetch(`${PI_API_BASE}/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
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

    // 사용자 지갑 주소 추출
    const userWalletAddress =
      meData.credentials?.wallet_address ||
      meData.wallet_address ||
      meData.public_key ||
      null;

    // ★ incomplete 결제 자동 취소
    try {
      const incompleteRes = await fetch(`${PI_API_BASE}/payments/incomplete_server_payments`, {
        headers: { Authorization: `Key ${PI_API_KEY}` },
      });

      if (incompleteRes.ok) {
        const incompleteData = await incompleteRes.json();
        const incompleteList = incompleteData.incomplete_server_payments || incompleteData || [];

        for (const p of incompleteList) {
          if (p.identifier) {
            await fetch(`${PI_API_BASE}/payments/${p.identifier}/cancel`, {
              method: "POST",
              headers: {
                Authorization: `Key ${PI_API_KEY}`,
                "Content-Type": "application/json",
              },
            }).catch(() => {}); // 취소 실패해도 계속 진행
          }
        }
      }
    } catch (e) {
      // incomplete 조회/취소 실패해도 새 결제 시도는 계속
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

    // 결제 상세에서 목적지 주소 확인
    let destination = userWalletAddress;
    if (!destination) {
      const paymentDetailRes = await fetch(`${PI_API_BASE}/payments/${paymentId}`, {
        headers: { Authorization: `Key ${PI_API_KEY}` },
      });
      if (paymentDetailRes.ok) {
        const paymentDetail = await paymentDetailRes.json();
        destination =
          paymentDetail.to_address ||
          paymentDetail.user?.wallet_address ||
          paymentDetail.wallet_address ||
          null;
      }
    }

    if (!destination) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: "Could not determine user wallet address",
          paymentId,
          meDataKeys: Object.keys(meData),
        }),
      };
    }

    // 2. Stellar TX 제출
    const server = new StellarSdk.Horizon.Server(HORIZON_URL);
    const sourceKeypair = StellarSdk.Keypair.fromSecret(PI_WALLET_SEED);

    const sourceAccount = await server.loadAccount(sourceKeypair.publicKey());
    const baseFee = await server.fetchBaseFee();

    const transaction = new StellarSdk.TransactionBuilder(sourceAccount, {
      fee: baseFee,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        StellarSdk.Operation.payment({
          destination: destination,
          asset: StellarSdk.Asset.native(),
          amount: "0.01",
        })
      )
      .addMemo(StellarSdk.Memo.text(paymentId))
      .setTimeout(180)
      .build();

    transaction.sign(sourceKeypair);

    let txid;
    try {
      const submitResult = await server.submitTransaction(transaction);
      txid = submitResult.hash || submitResult.id;
    } catch (submitErr) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: "Blockchain submit failed",
          detail: submitErr.response?.data || submitErr.message,
          paymentId,
        }),
      };
    }

    if (!txid) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: "No txid returned from submit", paymentId }),
      };
    }

    // 3. 완료 (complete)
    const completeRes = await fetch(`${PI_API_BASE}/payments/${paymentId}/complete`, {
      method: "POST",
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ txid }),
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
          txid,
        }),
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        paymentId,
        txid,
        message: "A2U payment created, submitted to blockchain, and completed",
        complete: completeData,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Server error", stack: err.stack }),
    };
  }
};
