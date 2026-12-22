import type { NextConfig } from "next";
const config: NextConfig = { output: "standalone", outputFileTracingRoot: process.cwd(), serverExternalPackages:['@aws-sdk/client-scheduler','sharp','tesseract.js','pdfjs-dist','@napi-rs/canvas'], outputFileTracingIncludes:{'/*':['./assets/ocr/**/*','./node_modules/tesseract.js/**/*','./node_modules/tesseract.js-core/**/*','./node_modules/pdfjs-dist/**/*','./node_modules/@napi-rs/canvas/**/*','./node_modules/@napi-rs/canvas-*/**/*','./node_modules/sharp/**/*','./node_modules/@img/**/*']} };
export default config;
