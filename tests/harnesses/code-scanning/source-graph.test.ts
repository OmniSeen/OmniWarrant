import { test, expect } from "bun:test";
import { buildSourceGraph } from "../../../src/harnesses/code-scanning/source-graph";
import type { Project } from "../../../src/harnesses/code-scanning/project";

test("source graph follows snapshot-local imports and exposes reverse callers and route leads", () => {
  const files = new Map([
    ["src/api/route.ts", `import { guard } from '@/auth';\nimport { db } from '../db';\nimport secret from '../../../outside';\nexport async function GET() { return guard(db); }`],
    ["src/auth/index.ts", "export const guard = x => x;"],
    ["src/db.ts", "export const db = {};"],
  ]);
  const graph = buildSourceGraph({files} as Project);
  expect(graph.summary).toEqual({files:3, importEdges:2, routeHandlers:1});
  expect(graph.neighbors("src/api/route.ts").edges).toEqual([
    {kind:"imports",file:"src/auth/index.ts"}, {kind:"imports",file:"src/db.ts"},
  ]);
  expect(graph.neighbors("src/db.ts").edges).toEqual([{kind:"imported_by",file:"src/api/route.ts"}]);
  expect(graph.neighbors("src/api/route.ts").routes).toEqual([{method:"GET",line:4}]);
  expect(graph.neighbors("../outside").error).toBeDefined();
});

const linked = (files: Record<string, string>, path: string) => {
  const graph = buildSourceGraph({ files: new Map(Object.entries(files)) } as Project);
  return (graph.neighbors(path).edges ?? []).filter(edge => edge.kind === "imports").map(edge => edge.file).sort();
};

test("source graph follows Python imports", () => {
  expect(linked({
    "app/routes/orders.py": "import os\nfrom app.auth import check_owner\nfrom ..db import models\nfrom . import forms\nimport app.services.billing as billing\n",
    "app/auth.py": "", "app/db/__init__.py": "", "app/db/models.py": "", "app/routes/__init__.py": "", "app/routes/forms.py": "", "app/services/billing.py": "",
  }, "app/routes/orders.py")).toEqual(["app/auth.py", "app/db/models.py", "app/routes/forms.py", "app/services/billing.py"]);
});

test("source graph follows Ruby requires and Rails class names", () => {
  expect(linked({
    "app/controllers/orders_controller.rb": "require_relative '../../lib/audit'\nclass OrdersController < ApplicationController\n  def show = OrderPolicy.new(Order.find(params[:id]))\nend",
    "app/controllers/application_controller.rb": "", "app/policies/order_policy.rb": "", "app/models/order.rb": "", "lib/audit.rb": "",
  }, "app/controllers/orders_controller.rb")).toEqual(["app/controllers/application_controller.rb", "app/models/order.rb", "app/policies/order_policy.rb", "lib/audit.rb"]);
});

test("source graph follows PHP includes and namespaces", () => {
  expect(linked({
    "public/order.php": "<?php\nrequire_once __DIR__ . '/../includes/session.php';\nuse App\\Services\\OrderService;\nuse Vendor\\Unknown\\Thing;\n",
    "includes/session.php": "", "app/Services/OrderService.php": "",
  }, "public/order.php")).toEqual(["app/Services/OrderService.php", "includes/session.php"]);
});

test("source graph follows Java and Kotlin imports and classes of the same package", () => {
  const root = "src/main/java/com/shop";
  expect(linked({
    [`${root}/web/OrderController.java`]: "package com.shop.web;\nimport com.shop.service.OrderService;\nimport java.util.List;\nclass OrderController { Guard guard; }",
    [`${root}/web/Guard.java`]: "", [`${root}/service/OrderService.java`]: "", [`${root}/web/Unused.java`]: "",
  }, `${root}/web/OrderController.java`)).toEqual([`${root}/service/OrderService.java`, `${root}/web/Guard.java`]);
  expect(linked({
    "src/shop/Routes.kt": "import shop.auth.checkOwner\n", "src/shop/auth/Checks.kt": "fun checkOwner(id: Long) {}",
  }, "src/shop/Routes.kt")).toEqual(["src/shop/auth/Checks.kt"]);
});

test("source graph follows Go packages, to the file that declares what is called", () => {
  expect(linked({
    "handlers/orders.go": 'package handlers\nimport (\n  "net/http"\n  "example.com/shop/internal/auth"\n  "github.com/other/thing/log"\n)\nfunc Orders() { auth.CheckOwner(); render() }',
    "internal/auth/owner.go": "package auth\nfunc CheckOwner() {}", "internal/auth/other.go": "package auth\nfunc Other() {}",
    "handlers/render.go": "package handlers\nfunc render() {}", "log/log.go": "package log", "http/http.go": "package http",
  }, "handlers/orders.go")).toEqual(["handlers/render.go", "internal/auth/owner.go"]);
});
