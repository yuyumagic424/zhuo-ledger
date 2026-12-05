/**
 * 内置分类树。
 *
 * 13 个一级分类：12 个支出大类 + 1 个收入大类（见 docs/design.md 第 9 节），
 * ID 固定，不可改名、不可删除。二级分类挂在对应一级分类下，ID 形如 `cat_food_takeout`。
 *
 * 约定：
 * - 全部为内置分类（builtin=true），默认可见（hidden=false）。
 * - 退款不单独设分类：退款由 `flowType='refund'` 表达，继承原消费的分类，在支出侧抵消。
 * - `order` 是「同级内」的排序号：一级 1..13，二级在各自父级内从 1 开始。
 */

import type { Category } from '../model/types'

function makeCategory(
  id: string,
  name: string,
  kind: Category['kind'],
  order: number,
  parentId?: string,
): Category {
  const category: Category = {
    id,
    name,
    kind,
    builtin: true,
    hidden: false,
    order,
  }
  if (parentId !== undefined) category.parentId = parentId
  return category
}

/** 支出分类 */
function make(id: string, name: string, order: number, parentId?: string): Category {
  return makeCategory(id, name, 'expense', order, parentId)
}

/** 收入分类 */
function makeIncome(id: string, name: string, order: number, parentId?: string): Category {
  return makeCategory(id, name, 'income', order, parentId)
}

export const BUILTIN_CATEGORIES: Category[] = [
  // 餐饮
  make('cat_food', '餐饮', 1),
  make('cat_food_takeout', '外卖', 1, 'cat_food'),
  make('cat_food_dinein', '堂食', 2, 'cat_food'),
  make('cat_food_coffee', '咖啡', 3, 'cat_food'),
  make('cat_food_drink', '饮品', 4, 'cat_food'),
  make('cat_food_snack', '零食', 5, 'cat_food'),
  make('cat_food_grocery', '买菜', 6, 'cat_food'),

  // 交通
  make('cat_transport', '交通', 2),
  make('cat_transport_public', '公交地铁', 1, 'cat_transport'),
  make('cat_transport_taxi', '打车', 2, 'cat_transport'),
  make('cat_transport_fuel', '加油', 3, 'cat_transport'),
  make('cat_transport_parking', '停车', 4, 'cat_transport'),
  make('cat_transport_train_plane', '火车飞机', 5, 'cat_transport'),

  // 购物
  make('cat_shopping', '购物', 3),
  make('cat_shopping_daily', '日用', 1, 'cat_shopping'),
  make('cat_shopping_digital', '数码', 2, 'cat_shopping'),
  make('cat_shopping_clothing', '服饰', 3, 'cat_shopping'),
  make('cat_shopping_beauty', '美妆', 4, 'cat_shopping'),

  // 居住
  make('cat_housing', '居住', 4),
  make('cat_housing_rent', '房租', 1, 'cat_housing'),
  make('cat_housing_property', '物业费', 2, 'cat_housing'),
  make('cat_housing_utility', '水电燃气', 3, 'cat_housing'),
  make('cat_housing_renovation', '装修建材', 4, 'cat_housing'),

  // 通讯
  make('cat_telecom', '通讯', 5),
  make('cat_telecom_phone', '话费', 1, 'cat_telecom'),
  make('cat_telecom_broadband', '宽带', 2, 'cat_telecom'),
  make('cat_telecom_data', '流量', 3, 'cat_telecom'),

  // 娱乐
  make('cat_entertainment', '娱乐', 6),
  make('cat_entertainment_video', '影视', 1, 'cat_entertainment'),
  make('cat_entertainment_music', '音乐', 2, 'cat_entertainment'),
  make('cat_entertainment_game', '游戏', 3, 'cat_entertainment'),
  make('cat_entertainment_subscription', '会员订阅', 4, 'cat_entertainment'),
  make('cat_entertainment_sport', '运动', 5, 'cat_entertainment'),

  // 医疗
  make('cat_medical', '医疗', 7),
  make('cat_medical_clinic', '门诊', 1, 'cat_medical'),
  make('cat_medical_medicine', '药品', 2, 'cat_medical'),
  make('cat_medical_dental', '口腔', 3, 'cat_medical'),
  make('cat_medical_checkup', '体检', 4, 'cat_medical'),

  // 教育
  make('cat_education', '教育', 8),
  make('cat_education_tuition', '学费', 1, 'cat_education'),
  make('cat_education_book', '书籍', 2, 'cat_education'),
  make('cat_education_training', '培训', 3, 'cat_education'),

  // 人情
  make('cat_social', '人情', 9),
  make('cat_social_redpacket', '红包', 1, 'cat_social'),
  make('cat_social_gift', '礼金', 2, 'cat_social'),
  make('cat_social_treat', '请客', 3, 'cat_social'),
  make('cat_social_donation', '捐赠', 4, 'cat_social'),

  // 宠物
  make('cat_pet', '宠物', 10),
  make('cat_pet_medical', '宠物医疗', 1, 'cat_pet'),
  make('cat_pet_supplies', '宠物用品', 2, 'cat_pet'),
  make('cat_pet_grooming', '宠物美容', 3, 'cat_pet'),
  make('cat_pet_boarding', '宠物寄养', 4, 'cat_pet'),

  // 旅行
  make('cat_travel', '旅行', 11),
  make('cat_travel_hotel', '住宿', 1, 'cat_travel'),
  make('cat_travel_ticket', '门票', 2, 'cat_travel'),
  make('cat_travel_visa', '签证', 3, 'cat_travel'),
  make('cat_travel_tour', '旅行团', 4, 'cat_travel'),

  // 其他
  make('cat_other', '其他', 12),
  make('cat_other_misc', '其他支出', 1, 'cat_other'),
  make('cat_other_uncategorized', '未分类', 2, 'cat_other'),
  make('cat_other_tax', '税费', 3, 'cat_other'),
  make('cat_other_social_insurance', '社保', 4, 'cat_other'),
  make('cat_other_software', '软件服务', 5, 'cat_other'),

  // 收入（12 个支出大类之外的唯一收入一级分类）
  makeIncome('cat_income', '收入', 13),
  makeIncome('cat_income_salary', '工资', 1, 'cat_income'),
  makeIncome('cat_income_bonus', '奖金', 2, 'cat_income'),
  makeIncome('cat_income_redpacket', '红包收入', 3, 'cat_income'),
  makeIncome('cat_income_invest', '理财收益', 4, 'cat_income'),
  makeIncome('cat_income_other', '其他收入', 5, 'cat_income'),
]

const CATEGORY_BY_ID = new Map<string, Category>(BUILTIN_CATEGORIES.map((c) => [c.id, c]))

/** 按 ID 取分类；不存在返回 undefined。 */
export function getCategoryById(id: string): Category | undefined {
  return CATEGORY_BY_ID.get(id)
}

/** 取某个一级大类下的二级分类，按 order 升序。 */
export function getChildCategories(parentId: string): Category[] {
  return BUILTIN_CATEGORIES.filter((c) => c.parentId === parentId).sort((a, b) => a.order - b.order)
}
