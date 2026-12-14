import crypto from "node:crypto";

export interface YggdrasilKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
  ephemeral: boolean;
  sign(value: string): string;
}

export function createYggdrasilKeyPair(configuredPrivateKeyPem?: string): YggdrasilKeyPair {
  let privateKeyPem: string;
  let publicKeyPem: string;
  let ephemeral = false;

  if (configuredPrivateKeyPem && configuredPrivateKeyPem.trim().length > 0) {
    privateKeyPem = configuredPrivateKeyPem.trim();
    const keyObj = crypto.createPublicKey(privateKeyPem);
    publicKeyPem = keyObj.export({ type: "spki", format: "pem" }).toString();
  } else {
    ephemeral = true;
    const pair = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    publicKeyPem = pair.publicKey;
    privateKeyPem = pair.privateKey;
  }

  return {
    publicKeyPem,
    privateKeyPem,
    ephemeral,
    sign(value: string): string {
      const signer = crypto.createSign("RSA-SHA1");
      signer.update(value, "utf8");
      signer.end();
      return signer.sign(privateKeyPem, "base64");
    },
  };
}

export function verifyYggdrasilSignature(
  value: string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  const verifier = crypto.createVerify("RSA-SHA1");
  verifier.update(value, "utf8");
  verifier.end();
  return verifier.verify(publicKeyPem, signatureBase64, "base64");
}
