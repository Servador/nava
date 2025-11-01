import express from "express";
import Database from "better-sqlite3";
import cors from "cors";
import bodyParser from "body-parser";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import jwt from "jsonwebtoken";

// ===============================
// 🧩 Setup Dasar
// ===============================
dotenv.config();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, "public")));

// ===============================
// ⚙️ Database Setup
// ===============================
const dbFolder = path.join(__dirname, "db");
if (!fs.existsSync(dbFolder)) fs.mkdirSync(dbFolder);

// ✅ Deteksi apakah di Vercel
const isVercel = process.env.VERCEL === "1";
const DB_FILE = isVercel ? ":memory:" : path.join(dbFolder, "nava.db");

if (!isVercel && !fs.existsSync(DB_FILE)) {
  console.log("📌 Membuat file SQLite baru");
  fs.writeFileSync(DB_FILE, "");
}

const db = new Database(DB_FILE);
db.pragma("foreign_keys = ON");
console.log("✅ Database Connected:", DB_FILE);

// ===============================
// 🗂️ Buat tabel jika belum ada
// ===============================
db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  category TEXT,
  image TEXT,
  stock INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  title TEXT,
  price INTEGER,
  stock INTEGER DEFAULT 0,
  FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  variant_id INTEGER,
  name TEXT,
  contact TEXT,
  method TEXT,
  total INTEGER,
  status TEXT DEFAULT 'pending',
  createdAt TEXT
);
`);

// ===============================
// 🌱 Auto-seed produk (jalan di awal Vercel / saat DB kosong)
// ===============================
(function seedIfEmpty() {
  const row = db.prepare("SELECT COUNT(*) AS c FROM products").get();
  if (row.c > 0) return;

  console.log("🌱 Seeding data produk ke database...");
  const products = [
    { name: "Netflix Premium", category: "Aplikasi Premium", image: "img/netflix.png" },
    { name: "CapCut Pro", category: "Aplikasi Premium", image: "img/capcut.png" },
    { name: "Prime Video", category: "Aplikasi Premium", image: "img/prime.png" },
    { name: "Canva Pro", category: "Aplikasi Premium", image: "img/canva.png" },
    { name: "Spotify", category: "Aplikasi Premium", image: "img/spotify.png" },
    { name: "Diamond ML", category: "Game", image: "img/ml.png" },
    { name: "Pulsa Telkomsel", category: "Pulsa", image: "img/telkom.png" },
  ];

  const insertProduct = db.prepare("INSERT INTO products (name, category, image, stock) VALUES (?,?,?,0)");
  const insertVariant = db.prepare("INSERT INTO product_variants (product_id, title, price, stock) VALUES (?,?,?,?)");
  const syncStock = db.prepare(`
    UPDATE products SET stock = (
      SELECT COALESCE(SUM(stock),0) FROM product_variants WHERE product_id=?
    ) WHERE id=?;
  `);

  const tx = db.transaction(() => {
    for (const p of products) {
      const pid = insertProduct.run(p.name, p.category, p.image).lastInsertRowid;
      insertVariant.run(pid, "Paket 1 Bulan", 20000, 10);
      insertVariant.run(pid, "Paket 3 Bulan", 50000, 5);
      syncStock.run(pid, pid);
    }
  });

  tx();
  console.log("✅ Seeding selesai.");
})();

// ===============================
// 🔐 Login & Token Admin
// ===============================
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@mail.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
const JWT_SECRET = process.env.JWT_SECRET || "supersecret";

function verifyToken(req, res, next) {
  const token = req.headers["authorization"]?.split(" ")[1];
  if (!token) return res.status(401).json({ error: "Unauthorized" });

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(403).json({ error: "Invalid Token" });
  }
}

app.post("/api/login", (req, res) => {
  const { email, password } = req.body;
  if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD)
    return res.status(401).json({ error: "Email/Password salah" });

  const token = jwt.sign({ email }, JWT_SECRET, { expiresIn: "2h" });
  res.json({ token });
});

// ===============================
// 🛍️ API PRODUK & ORDER
// ===============================
app.get("/api/products", (_, res) => {
  const products = db.prepare("SELECT * FROM products").all();
  const variants = db.prepare("SELECT * FROM product_variants").all();

  const map = {};
  products.forEach(p => (map[p.id] = { ...p, variants: [] }));
  variants.forEach(v => map[v.product_id]?.variants.push(v));

  res.json(Object.values(map));
});

app.post("/api/orders", (req, res) => {
  const { product_id, variant_id, name, contact, method, total } = req.body;
  const createdAt = new Date().toISOString();

  const result = db
    .prepare(
      "INSERT INTO orders (product_id, variant_id, name, contact, method, total, createdAt) VALUES (?,?,?,?,?,?,?)"
    )
    .run(product_id, variant_id, name, contact, method, total, createdAt);

  db.prepare("UPDATE product_variants SET stock = stock - 1 WHERE id=?").run(variant_id);
  db.prepare(`
    UPDATE products SET stock = (
      SELECT COALESCE(SUM(stock),0) FROM product_variants WHERE product_id=?
    ) WHERE id=?;
  `).run(product_id, product_id);

  res.json({ id: result.lastInsertRowid });
});

app.get("/api/orders/:id", (req, res) => {
  const row = db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.title AS variant_title
       FROM orders o
       LEFT JOIN products p ON o.product_id=p.id
       LEFT JOIN product_variants v ON o.variant_id=v.id
       WHERE o.id=?`
    )
    .get(req.params.id);

  if (!row) return res.status(404).json({ error: "Order tidak ditemukan" });
  row.formattedId = "NV" + String(row.id).padStart(5, "0");
  res.json(row);
});

// ===============================
// 🧰 ADMIN PANEL ENDPOINTS
// ===============================
app.get("/api/admin/products", verifyToken, (_, res) => {
  const products = db.prepare("SELECT * FROM products").all();
  const variants = db.prepare("SELECT * FROM product_variants").all();
  const map = {};
  products.forEach(p => (map[p.id] = { ...p, variants: [] }));
  variants.forEach(v => map[v.product_id]?.variants.push(v));
  res.json(Object.values(map));
});

app.get("/api/admin/orders", verifyToken, (_, res) => {
  const rows = db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.title AS variant_title
       FROM orders o
       LEFT JOIN products p ON o.product_id=p.id
       LEFT JOIN product_variants v ON o.variant_id=v.id
       ORDER BY o.id DESC`
    )
    .all();
  res.json(rows);
});

// ===============================
// 🌐 Routing & Server
// ===============================
app.get("/", (_, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("*", (_, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Server running on PORT ${PORT}`));