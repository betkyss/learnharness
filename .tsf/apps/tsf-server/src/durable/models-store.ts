import type { ModelsStore, ModelsStoreEntry, ModelsStoreOperationOptions } from "@earendil-works/pi-ai";
import { ProviderStore } from "./provider-store.ts";

export class FileModelsStore extends ProviderStore<ModelsStoreEntry> implements ModelsStore {
  async write(provider: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
    await this.update(provider, async () => entry, options);
  }
}
