const mongoose = require("mongoose");

// Gửi lỗi theo định dạng thống nhất { error: { code, message, details? } }
function fail(res, status, code, message, details) {
  const error = { code, message };
  if (details && details.length) error.details = details;
  return res.status(status).json({ error });
}

const detail = (field, issue, message) => ({ field, issue, message });

// Body phải là một object JSON (không phải mảng, chuỗi, số…)
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Lỗi cho các trường không nằm trong allow-list (chống mass assignment)
function notAllowedFields(body, allowed) {
  return Object.keys(body || {})
    .filter((k) => !allowed.includes(k))
    .map((k) => detail(k, "FIELD_NOT_ALLOWED", `Trường '${k}' không được phép gửi lên endpoint này.`));
}

const isObjectId = (id) => mongoose.isValidObjectId(id) && String(new mongoose.Types.ObjectId(id)) === String(id);

// ---- Kiểm tra giá trị trường (dùng chung cho POST/PATCH) ----
const EMAIL_RE = /^\S+@\S+\.\S+$/;
const PHONE_RE = /^\+[1-9]\d{7,14}$/;

function checkEmail(value, details) {
  if (typeof value !== "string" || !value.trim()) return details.push(detail("email", "REQUIRED", "Email không được để trống."));
  if (!EMAIL_RE.test(value.trim())) details.push(detail("email", "INVALID_VALUE", "Email không đúng định dạng."));
}

function checkFullName(value, details) {
  if (typeof value !== "string" || !value.trim()) return details.push(detail("fullName", "REQUIRED", "Họ tên không được để trống."));
  const len = value.trim().length;
  if (len < 2 || len > 100) details.push(detail("fullName", "INVALID_VALUE", "Họ tên phải từ 2 đến 100 ký tự."));
}

function checkPhone(value, details) {
  if (value === null || value === undefined) return; // không bắt buộc
  if (typeof value !== "string" || !PHONE_RE.test(value.trim()))
    details.push(detail("phone", "INVALID_VALUE", "Số điện thoại theo định dạng E.164, ví dụ +84912345678."));
}

// Đọc và kiểm tra page/limit
function parsePaging(query, details) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 10 : Number(query.limit);
  if (!Number.isInteger(page) || page < 1) details.push(detail("page", "INVALID_VALUE", "page phải là số nguyên ≥ 1."));
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) details.push(detail("limit", "OUT_OF_RANGE", "limit phải trong khoảng 1–100."));
  return { page, limit };
}

// sort=-createdAt,fullName -> { createdAt: -1, fullName: 1 }
function parseSort(raw, allowed, details) {
  const sort = {};
  for (const part of String(raw).split(",").map((s) => s.trim()).filter(Boolean)) {
    const field = part.replace(/^-/, "");
    if (!allowed.includes(field)) {
      details.push(detail("sort", "FIELD_NOT_SORTABLE", `Không sắp xếp được theo '${field}'.`));
      continue;
    }
    sort[field] = part.startsWith("-") ? -1 : 1;
  }
  return sort;
}

// Từ khóa tìm kiếm q: nếu có thì tối thiểu 2 ký tự
function parseKeyword(raw, details) {
  if (raw === undefined || raw === "") return null;
  const q = String(raw).trim();
  if (q.length < 2) {
    details.push(detail("q", "TOO_SHORT", "Từ khóa tìm kiếm tối thiểu 2 ký tự."));
    return null;
  }
  return q;
}

// Thoát ký tự đặc biệt trước khi đưa từ khóa vào $regex
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Tìm kiếm không phân biệt dấu tiếng Việt: "nguyen" khớp "Nguyễn".
// Bỏ dấu từ khóa, thoát ký tự đặc biệt, rồi thay mỗi nguyên âm/d bằng lớp ký tự gồm mọi biến thể có dấu.
const VI_CLASSES = {
  a: "aàáảãạăằắẳẵặâầấẩẫậ",
  e: "eèéẻẽẹêềếểễệ",
  i: "iìíỉĩị",
  o: "oòóỏõọôồốổỗộơờớởỡợ",
  u: "uùúủũụưừứửữự",
  y: "yỳýỷỹỵ",
  d: "dđ",
};
const stripVietnamese = (s) =>
  String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
const keywordRegex = (keyword) =>
  escapeRegex(stripVietnamese(keyword).toLowerCase()).replace(/[aeiouyd]/g, (ch) => `[${VI_CLASSES[ch]}]`);

const pageMeta = (page, limit, totalItems) => ({ page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) });

// ---- Biểu diễn tài nguyên: CHỈ chọn trường được phép trả ra ----
const roleSummary = (r) => ({ id: String(r._id), code: r.code, name: r.name });

function userView(u) {
  return {
    id: String(u._id),
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    status: u.status,
    roles: (u.roles || []).filter((r) => r && r.code).map(roleSummary),
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

function roleView(r, userCount) {
  return {
    id: String(r._id),
    code: r.code,
    name: r.name,
    description: r.description,
    isSystem: r.isSystem,
    permissions: [...r.permissions],
    userCount,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

const permissionView = (p) => ({ code: p.code, resource: p.resource, action: p.action, description: p.description });

module.exports = {
  fail,
  detail,
  isPlainObject,
  notAllowedFields,
  isObjectId,
  checkEmail,
  checkFullName,
  checkPhone,
  parsePaging,
  parseSort,
  parseKeyword,
  escapeRegex,
  keywordRegex,
  pageMeta,
  userView,
  roleView,
  roleSummary,
  permissionView,
};
