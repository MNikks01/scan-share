import { loadConfig } from "./config.js";
import { S3Storage } from "./lib/storage.js";

// One-shot: make sure the bucket exists. Compose runs it before the API starts; on AWS the bucket is made by infrastructure.
const storage = new S3Storage(loadConfig());
console.log((await storage.ensureBucket()) ? "bucket created" : "bucket exists");
