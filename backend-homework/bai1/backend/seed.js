require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const Permission = require("./models/Permission");
const Role = require("./models/Role");
const User = require("./models/User");

// Mật khẩu KHÔNG ghi trong mã nguồn (repo public): đọc từ .env khi chạy seed
const STUDENT_PASSWORD = process.env.SEED_PASSWORD;
const GV_PASSWORD = process.env.SEED_GV_PASSWORD;
const PASSWORD_RE = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
if (!PASSWORD_RE.test(STUDENT_PASSWORD || "") || !PASSWORD_RE.test(GV_PASSWORD || "")) {
  console.error("Đặt SEED_PASSWORD và SEED_GV_PASSWORD trong .env (≥ 8 ký tự, có chữ hoa, chữ số, ký tự đặc biệt).");
  process.exit(1);
}

const PERMISSIONS = [
  ["users:read", "Xem danh sách và chi tiết người dùng"],
  ["users:create", "Tạo người dùng"],
  ["users:update", "Sửa thông tin, khóa/mở khóa người dùng"],
  ["users:delete", "Xóa người dùng"],
  ["roles:read", "Xem vai trò và quyền của vai trò"],
  ["roles:create", "Tạo vai trò"],
  ["roles:update", "Sửa vai trò, thay bộ quyền của vai trò"],
  ["roles:delete", "Xóa vai trò"],
  ["roles:assign", "Gán / gỡ vai trò cho người dùng"],
  ["permissions:read", "Xem danh mục quyền"],
].map(([code, description]) => ({ code, resource: code.split(":")[0], action: code.split(":")[1], description }));

// Ma trận quyền theo mục II.1.5 của đề
const ROLES = [
  {
    code: "super-admin",
    name: "Quản trị viên tối cao",
    description: "Toàn quyền hệ thống",
    isSystem: true,
    permissions: PERMISSIONS.map((p) => p.code),
  },
  {
    code: "user-manager",
    name: "Quản lý người dùng",
    description: "Quản lý tài khoản và gán vai trò",
    isSystem: true,
    permissions: ["users:read", "users:create", "users:update", "roles:read", "roles:assign", "permissions:read"],
  },
  {
    code: "auditor",
    name: "Kiểm toán viên",
    description: "Chỉ xem người dùng, vai trò và danh mục quyền",
    isSystem: true,
    permissions: ["users:read", "roles:read", "permissions:read"],
  },
  { code: "member", name: "Thành viên", description: "Người dùng thông thường", isSystem: true, permissions: [] },
  // Vai trò tự tạo (không phải hệ thống), được gán cho ít nhất 1 người
  {
    code: "tro-giang",
    name: "Trợ giảng",
    description: "Hỗ trợ xem danh sách người dùng",
    isSystem: false,
    permissions: ["users:read", "roles:read"],
  },
];

// Dữ liệu tối thiểu (mục III.1.11): bản thân đầu tiên, nhóm BTL, các bạn xung quanh
const USERS = [
  { email: "Minh.LA2416561@sis.hust.edu.vn", fullName: "Lê Anh Minh", roles: ["super-admin"] },
  { email: "Dung.NT235053@sis.hust.edu.vn", fullName: "Nguyễn Trí Dũng", roles: ["user-manager"] },
  { email: "Phuc.CH235398@sis.hust.edu.vn", fullName: "Cao Hữu Phúc", roles: ["auditor"] },
  { email: "Minh.ND2416567@sis.hust.edu.vn", fullName: "Nguyễn Đăng Minh", roles: ["member"] },
  { email: "Long.NH2416549@sis.hust.edu.vn", fullName: "Nguyễn Hoàng Long", roles: ["member", "tro-giang"] },
  // 4 tài khoản riêng cho giảng viên kiểm tra bản online
  { email: "gv.admin@example.com", fullName: "GV kiểm tra - Super admin", roles: ["super-admin"], gv: true },
  { email: "gv.manager@example.com", fullName: "GV kiểm tra - User manager", roles: ["user-manager"], gv: true },
  { email: "gv.auditor@example.com", fullName: "GV kiểm tra - Auditor", roles: ["auditor"], gv: true },
  { email: "gv.member@example.com", fullName: "GV kiểm tra - Member", roles: ["member"], gv: true },
];

// --if-empty: chỉ seed khi CSDL chưa có dữ liệu (dùng trong Build Command của Render, không xóa dữ liệu đang có)
const IF_EMPTY = process.argv.includes("--if-empty");

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  if (IF_EMPTY && (await Permission.estimatedDocumentCount()) > 0) {
    console.log("CSDL đã có dữ liệu, bỏ qua seed.");
    return mongoose.disconnect();
  }
  await Promise.all([Permission.deleteMany({}), Role.deleteMany({}), User.deleteMany({})]);
  await Promise.all([Permission.init(), Role.init(), User.init()]); // tạo unique index

  await Permission.insertMany(PERMISSIONS);
  const roles = await Role.insertMany(ROLES);
  const roleId = Object.fromEntries(roles.map((r) => [r.code, r._id]));

  // Tạo theo thứ tự NGƯỢC để người đầu danh sách USERS có createdAt mới nhất
  // -> đứng đầu bảng khi sắp xếp mặc định -createdAt
  const [studentHash, gvHash] = await Promise.all([bcrypt.hash(STUDENT_PASSWORD, 10), bcrypt.hash(GV_PASSWORD, 10)]);
  for (const u of [...USERS].reverse()) {
    await User.create({
      email: u.email,
      fullName: u.fullName,
      phone: u.phone ?? null,
      passwordHash: u.gv ? gvHash : studentHash,
      roles: u.roles.map((code) => roleId[code]),
    });
    await new Promise((r) => setTimeout(r, 20)); // createdAt khác nhau
  }

  console.log(`Đã tạo ${PERMISSIONS.length} quyền, ${roles.length} vai trò, ${USERS.length} người dùng.`);
  await mongoose.disconnect();
})();
