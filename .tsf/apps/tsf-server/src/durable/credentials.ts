import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { ProviderStore } from "./provider-store.ts";

export class FileCredentialStore extends ProviderStore<Credential> implements CredentialStore {
  async list(options?: AuthOperationOptions): Promise<CredentialInfo[]> {
    return Object.entries(this.entries(options)).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }

  modify(id: string, fn: (current?: Credential) => Promise<Credential | undefined>, options?: AuthOperationOptions) {
    return this.update(id, fn, options);
  }
}
