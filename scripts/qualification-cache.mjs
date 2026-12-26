// Real-client cache-only inference; misses fail instead of downloading weights.
import { env } from "@huggingface/transformers";
if (!process.env.HF_HOME) throw new Error("Explicit HF_HOME is required");
env.cacheDir = process.env.HF_HOME;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.hfToken = null;
env.fetch = async () => {
  throw new Error("Model network access disabled during client qualification");
};
