import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";

import { OrganizationUserApiService } from "@bitwarden/admin-console/common";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";

import { GroupApiService } from "../../admin-console/organizations/core/services/group/group-api.service";

import { SecretsManagerService } from "./secrets-manager.service";
import { SmNamesService } from "./sm-names.service";

describe("SmNamesService", () => {
  const organizationUserApiService = mock<OrganizationUserApiService>();
  const groupApiService = mock<GroupApiService>();
  const secretsManagerService = mock<SecretsManagerService>();
  let service: SmNamesService;

  beforeEach(() => {
    mockReset(organizationUserApiService);
    mockReset(groupApiService);
    mockReset(secretsManagerService);
    TestBed.configureTestingModule({
      providers: [
        { provide: OrganizationUserApiService, useValue: organizationUserApiService },
        { provide: GroupApiService, useValue: groupApiService },
        { provide: SecretsManagerService, useValue: secretsManagerService },
      ],
    });
    service = TestBed.inject(SmNamesService);
  });

  it.each([
    ["members", () => service.members("o1")],
    ["people", () => service.people("o1", true)],
  ])("asks no official path for %s when the Secrets Manager refuses", async (_, ask) => {
    secretsManagerService.getMachineAccounts.mockRejectedValue(new ErrorResponse(null, 404));

    await expect(ask()).rejects.toBeInstanceOf(ErrorResponse);

    expect(organizationUserApiService.getAllMiniUserDetails).not.toHaveBeenCalled();
    expect(groupApiService.getAll).not.toHaveBeenCalled();
  });
});
