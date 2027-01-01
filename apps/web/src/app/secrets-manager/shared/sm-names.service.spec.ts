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

  it("gives the email and the name of the group for the server to compare", async () => {
    organizationUserApiService.getAllMiniUserDetails.mockResolvedValue({
      data: [{ id: "u", name: "Ben", email: "ben@example.com" }],
    } as never);
    groupApiService.getAll.mockResolvedValue([{ id: "g", name: "Devs" }] as never);

    const { members, expected } = await service.people("o1", true);

    expect(members.get("u")).toBe("Ben (ben@example.com)");
    expect([...expected]).toEqual([
      ["u", "ben@example.com"],
      ["g", "Devs"],
    ]);
  });

  it("shows members with their email, since they choose their name themselves", async () => {
    organizationUserApiService.getAllMiniUserDetails.mockResolvedValue({
      data: [
        { id: "m1", userId: "u1", name: "Ann\u2800", email: "eve@example.com" },
        { id: "m2", userId: "u2", name: "", email: "ben@example.com" },
      ],
    } as never);

    const { byMemberId, byUserId } = await service.members("o1");

    expect(byUserId.get("u1")).toBe("Ann⟨U+2800⟩ (eve@example.com)");
    expect(byMemberId.get("m2")).toBe("ben@example.com");
  });

  it("makes no request about groups while they are off", async () => {
    organizationUserApiService.getAllMiniUserDetails.mockResolvedValue({ data: [] } as never);

    await service.people("o1", false);

    expect(groupApiService.getAll).not.toHaveBeenCalled();
  });

  it("asks no official path for members once they are not wanted", async () => {
    await expect(service.members("o1", () => false)).rejects.toThrow();

    expect(organizationUserApiService.getAllMiniUserDetails).not.toHaveBeenCalled();
  });
});
