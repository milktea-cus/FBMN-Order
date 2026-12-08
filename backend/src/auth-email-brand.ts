// All mail branding belongs in code, not a separate set of runtime secrets.
export const authEmailBrand = Object.freeze({
  name: "Futurebook Miền Nam",
  from: "Futurebook Miền Nam <otp@fbmn.vn>",
  logoPath: "/branding/fbmn-transparent-logo.webp",
  website: "https://fbmn.vn",
  email: "info@futurebook.vn",
  phone: "090 154 77 45",
  address: "1092A Lê Đức Anh (QL01A), P. Tân Tạo, TP.HCM",
  facebook: "https://facebook.com/futurebook.miennam",
});
export type OtpPurpose = "sign-in" | "email-verification" | "forget-password";
export function renderAuthEmail(purpose: OtpPurpose, otp: string, logoOrigin: string) {
  if (!/^\d{6}$/.test(otp)) throw new Error("Invalid OTP");
  const action = {
    "sign-in": "đăng nhập",
    "email-verification": "xác thực email",
    "forget-password": "đặt lại mật khẩu",
  }[purpose];
  const b = authEmailBrand;
  const subject = "Futurebook Miền Nam – Mã " + action;
  const text = [
    "Futurebook Miền Nam", "Mã " + action + " của anh/chị: " + otp,
    "Mã chỉ dùng một lần và có thời hạn. Không chia sẻ mã với bất kỳ ai.",
    "Nếu anh/chị không yêu cầu, vui lòng bỏ qua email này.",
    "", b.name, b.website, b.email, b.phone, b.address, b.facebook,
  ].join("\n");
  const html = '<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;background:#f5f2fb;color:#211b32;font-family:Arial,sans-serif">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" style="max-width:560px;background:#fff;border:1px solid #e5dff1;border-radius:16px" cellspacing="0" cellpadding="0">' +
    '<tr><td style="padding:28px 24px;text-align:center;border-bottom:1px solid #e5dff1">' +
    '<img src="' + logoOrigin + b.logoPath + '" width="240" height="67" alt="Futurebook Miền Nam" style="max-width:100%;height:auto;border:0">' +
    '<p style="margin:12px 0 0;color:#6435a6;font-size:14px;font-weight:bold">FUTUREBOOK MIỀN NAM</p></td></tr>' +
    '<tr><td style="padding:28px 24px"><h1 style="font-size:22px;margin:0 0 16px">Mã ' + action + '</h1>' +
    '<p style="line-height:1.6">Xin chào anh/chị, sử dụng mã dưới đây để ' + action + ' tài khoản FBMN.</p>' +
    '<p style="padding:20px 8px;background:#f3edff;color:#54278f;text-align:center;font-size:32px;font-weight:bold;letter-spacing:6px;border-radius:10px">' + otp + '</p>' +
    '<p style="font-size:14px;line-height:1.6">Mã chỉ dùng một lần và có thời hạn. Không chia sẻ mã với bất kỳ ai. Nếu anh/chị không yêu cầu, vui lòng bỏ qua email này.</p></td></tr>' +
    '<tr><td style="padding:20px 24px;background:#f9f6ff;border-top:1px solid #e5dff1;font-size:13px;line-height:1.7">' +
    '<strong style="color:#54278f">Futurebook Miền Nam</strong><br>' +
    '<a style="color:#54278f" href="' + b.website + '">' + b.website + '</a><br>' +
    '<a style="color:#54278f" href="mailto:' + b.email + '">' + b.email + '</a><br>' +
    '<a style="color:#54278f" href="tel:+84901547745">' + b.phone + '</a><br>' + b.address + '<br>' +
    '<a style="color:#54278f" href="' + b.facebook + '">Facebook Futurebook Miền Nam</a>' +
    '</td></tr></table></td></tr></table></body></html>';
  return {subject, text, html};
}
