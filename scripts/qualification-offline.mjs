// Qualification subprocess only: stop the normal background model warm-up from
// downloading anything. No fake embedding/model output is supplied.
import { env } from "@huggingface/transformers";
env.allowRemoteModels = false;
env.allowLocalModels = false;
env.useBrowserCache = false;
env.cacheDir = process.env.HF_HOME;
