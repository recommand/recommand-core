import { Server } from "@recommand/lib/api";
import createRoleServer, { type CreateRole } from "./create-role";
import deleteRoleServer, { type DeleteRole } from "./delete-role";
import getMemberRolesServer, { type GetMemberRoles } from "./get-member-roles";
import getRoleServer, { type GetRole } from "./get-role";
import listRolesServer, { type ListRoles } from "./list-roles";
import setMemberRolesServer, { type SetMemberRoles } from "./set-member-roles";
import updateRoleServer, { type UpdateRole } from "./update-role";

export type Roles =
  | ListRoles
  | GetRole
  | CreateRole
  | UpdateRole
  | DeleteRole
  | GetMemberRoles
  | SetMemberRoles;

const server = new Server();

server.route("/", listRolesServer);
server.route("/", getRoleServer);
server.route("/", createRoleServer);
server.route("/", updateRoleServer);
server.route("/", deleteRoleServer);
server.route("/", getMemberRolesServer);
server.route("/", setMemberRolesServer);

export default server;
