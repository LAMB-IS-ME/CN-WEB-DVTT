# Ex3 – Fullstack RBAC (IT4409)

Lê Anh Minh – 202416561 – Lớp 172920

Quản lý người dùng và phân quyền theo vai trò (RBAC): Backend Express 5 + Mongoose (MongoDB Atlas), Frontend React CDN + Axios.

| Thành phần | Đường dẫn |
|---|---|
| Frontend (GitHub Pages) | https://lamb-is-me.github.io/CN-WEB-DVTT/backend-homework/bai1/frontend/ |
| Backend (Render) | https://it4409-rbac-202416561.onrender.com/api/v1 |
| Postman collection | [postman/RBAC-T01-T24.postman_collection.json](postman/RBAC-T01-T24.postman_collection.json) |

## Cấu trúc

```
bai1/
├── backend/                 Express API (Render: Root Directory = backend-homework/bai1/backend)
│   ├── server.js            CORS whitelist, routes, 404 JSON, error handler
│   ├── seed.js              danh mục quyền, 4 vai trò hệ thống + tro-giang, dữ liệu lớp
│   ├── models/              Permission, Role, User
│   ├── middleware/          auth.js (authenticate, requirePermission), load.js (loadUser, loadRole)
│   ├── routes/              auth.js, users.js, roles.js, permissions.js
│   └── utils/               http.js (lỗi, phân trang, biểu diễn), rbac.js (leo thang, super-admin cuối)
├── frontend/index.html      React 18 + Babel + Axios qua CDN
└── postman/                 T01–T24
```

## Chạy ở máy

```bash
cd backend
cp .env.example .env        # điền MONGODB_URI, JWT_SECRET, SEED_PASSWORD, SEED_GV_PASSWORD
npm install
npm run seed                # xóa và tạo lại dữ liệu mẫu
npm start                   # http://localhost:3001/api/v1
```

Mở `frontend/index.html` bằng VS Code Live Server (`http://127.0.0.1:5500`). Trang tự gọi backend local khi chạy ở localhost/127.0.0.1, còn trên GitHub Pages thì gọi backend Render.

Mật khẩu tài khoản mẫu không nằm trong repo (đọc từ `.env` khi seed). Tài khoản cho giảng viên ghi trong báo cáo.

## Postman

Import collection, đặt biến `baseUrl` (vd. `https://it4409-rbac-202416561.onrender.com/api/v1`) và `gvPassword`, rồi chạy cả collection bằng Collection Runner. Mỗi lần chạy tạo email mới theo `runId` nên chạy lại nhiều lần được.
